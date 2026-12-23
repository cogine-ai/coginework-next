import type { ChannelId, ChannelConnection } from '../../protocol/channels.ts'
import {
  changeDelivery,
  pendingQuestion,
  materialize,
  type ChannelRoute,
  type ChannelService,
  type Outgoing,
} from '../channels.ts'
import type { Work } from '../work.ts'
import type { Api } from '../api.ts'
import { readEdition } from '../files/artifacts.ts'
import { packProject } from '../files/projects.ts'
import type { Store } from '../store.ts'

export type Transport = {
  channel: ChannelId
  available: (route: ChannelRoute) => boolean
  files: boolean
  read?: ChannelService['read']
  status: () => ChannelConnection['state']
  post: (
    row: Outgoing,
    route: ChannelRoute,
    signal: AbortSignal,
  ) => Promise<string | number | undefined>
  handle?: NonNullable<Api['channel']>
  close?: () => void | Promise<void>
}

export function deliveryFile(db: Store, row: Outgoing) {
  const file = row.file!
  return file.bundle
    ? packProject(db, file.id, file.version)
    : readEdition(db, row.taskId, file.id, file.version)
}

// Recover previously issued effects once for all providers. Each conversation
// sends in order, even if several channels run on the same host.
export function dispatchChannels(work: Work, drivers: Transport[]) {
  const db = work.db
  const driver = (route: ChannelRoute) =>
    drivers.find((d) => d.channel === route.channel && d.available(route))
  const available = (route: ChannelRoute) => !!driver(route)
  work.channel = {
    available,
    async read(route, messageId, signal) {
      const transport = driver(route)
      if (!transport?.read) throw Error('Reference downloads disabled')
      return transport.read(route, messageId, signal)
    },
    files: (route) => !!driver(route)?.files,
    connections: () =>
      drivers.map((d) => ({ channel: d.channel, state: d.status(), files: d.files, inputs: !!d.read })),
  }
  const outstanding = new Map<string, Promise<void>>()
  let closing = false
  const abort = new AbortController()

  async function drain(routeId: string) {
    while (!closing) {
      const route = db.get('channelRoutes', routeId)
      if (!route?.enabled) return
      const provider = driver(route)
      if (!provider) return
      const row = db.list(
        'outgoing',
        "AND parent=? AND state='pending' ORDER BY seq LIMIT 1",
        routeId,
      )[0]
      if (!row) return
      if (
        row.epoch !== route.revision ||
        (row.question && !pendingQuestion(db.require('turns', row.turnId), row.question)) ||
        (row.file && !provider.files)
      ) {
        db.write(() => changeDelivery(db, row, 'detached'))
        continue
      }
      const issued = db.write(() => changeDelivery(db, row, 'sending', { attempts: row.attempts + 1 }))
      try {
        const remoteId = await provider.post(issued, route, abort.signal)
        db.write(() =>
          changeDelivery(db, issued, remoteId === undefined ? 'declined' : 'sent', { remoteId }),
        )
      } catch {
        db.write(() => changeDelivery(db, issued, 'unknown'))
      }
    }
  }
  function inspect(task?: string) {
    if (closing) return
    const watches = task
      ? db.list('replyWatches', "AND parent=? AND state='watching'", task)
      : db.list('replyWatches', "AND state='watching'")
    for (const watch of watches) materialize(db, watch)
    const ids = new Set(db.list('outgoing', "AND state='pending'").map((r) => r.routeId))
    for (const routeId of ids) {
      const route = db.get('channelRoutes', routeId)
      if (outstanding.has(routeId) || !route?.enabled || !available(route)) continue
      const promise = Promise.resolve()
        .then(() => drain(routeId))
        .finally(() => outstanding.delete(routeId))
      outstanding.set(routeId, promise)
    }
  }
  const interrupted = db.list('outgoing', "AND state='sending'")
  const old = db.list('incoming', "AND state IN ('pending','sending')")
  if (interrupted.length || old.length)
    db.write(() => {
      for (const row of interrupted) changeDelivery(db, row, 'unknown')
      // Old versions do not have a verifiable route for in-flight deliveries.
      for (const row of old) db.put('incoming', { ...row, delivery: 'unknown' }, row.taskId, 'unknown')
    })
  const off = db.subscribe((p) => {
    if (p.type === 'changed' && p.taskId) inspect(p.taskId)
  })
  inspect()

  return {
    handle: drivers.find((d) => d.handle)?.handle,
    async close() {
      closing = true
      off()
      abort.abort()
      await Promise.allSettled([...outstanding.values(), ...drivers.map((d) => d.close?.())])
    },
  }
}
