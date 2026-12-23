import { translation } from '../i18n/language.ts'
import { tr } from '../i18n/workspace.ts'
import { useEffect, useState, useCallback, useSyncExternalStore } from 'react'
import { decodeLive, type WireEvent } from '../../src/protocol/live.ts'
import type { Home, Item, Pulse } from '../../src/protocol/views.ts'
import { Client, RemoteError } from '../../src/protocol/client.ts'
import type { PairStatus } from '../../src/protocol/connect.ts'
import { heartbeatMs, resumeIdleMs, staleStreamMs } from '../../src/protocol/activity.ts'
import { save, read, scope } from './drafts.ts'

export const client = new Client()
export const message = (error: unknown) =>
  error instanceof RemoteError
    ? (translation(error)?.message ?? error.message)
    : error instanceof Error && error.name !== 'TypeError'
      ? error.message
      : tr('暂时无法连接主机，请检查网络后重试')
export function useNarrow(query = '(max-width: 760px)') {
  const [small, set] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const media = matchMedia(query)
    const change = () => set(media.matches)
    change()
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [query])
  return small
}
type Snapshot = {
  home: Home
  selected?: string
  item?: Item
  agentId: string
  online: boolean
  loading: boolean
  error?: string
}
type Stream = Extract<Pulse, { type: 'live' }>
const liveKey = (x: { turnId: string; attempt: number }) => x.turnId + '_' + x.attempt
export class Session {
  private listeners = new Set<() => void>()
  private liveListeners = new Set<() => void>()
  private source?: EventSource
  private watching = ''
  private active = true
  private scheduled?: number
  private request?: AbortController
  private lastActivity = 0
  private again = false
  private generation = 0
  private readonly status: (s: PairStatus) => void
  private snapshot: Snapshot
  private latest = new Map<string, Stream>()
  private readonly key: string
  private cursor = 0
  constructor(home: Home, status: (s: PairStatus) => void) {
    this.key = scope(home)
    this.status = status
    const id = new URLSearchParams(location.hash.slice(1)).get('task') ?? undefined
    const preferred = read(localStorage, this.key + '.agent', 'default')
    const agentId = home.agents.find((a) => !a.archived && a.id === preferred)?.id ?? 'default'
    this.snapshot = { home, agentId, online: true, selected: id, loading: !!id }
    this.cursor = home.cursor
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  subscribeLive = (listener: () => void) => {
    this.liveListeners.add(listener)
    return () => {
      this.liveListeners.delete(listener)
    }
  }
  get = () => this.snapshot
  frame = (id: string) => this.latest.get(id)
  private update(patch: Partial<Snapshot>) {
    if (!this.active) return
    this.snapshot = { ...this.snapshot, ...patch }
    this.listeners.forEach((f) => f())
  }
  select = (id?: string, agent?: string, navigate = true) => {
    if (agent) save(localStorage, this.key + '.agent', agent)
    const agentId =
      agent ?? this.snapshot.home.tasks.find((t) => t.id === id)?.agentId ?? this.snapshot.agentId
    this.generation++
    this.request?.abort()
    this.latest.clear()
    const watch = this.snapshot.home.tasks.some((task) => task.id === id && task.active) ? id! : ''
    if (this.watching !== watch || watch) this.connect(watch)
    this.update({ selected: id, item: undefined, loading: !!id, agentId, error: undefined })
    if (navigate) history.pushState(null, '', id ? '#task=' + id : location.pathname)
    if (!this.active) return
    if (id || (this.snapshot.home.hasMore && this.snapshot.home.history?.agentId !== agentId)) {
      // A task switch already reads the entire current snapshot. Only background updates need batching.
      window.clearTimeout(this.scheduled)
      this.scheduled = undefined
      this.again = false
      void this.load()
    }
  }
  refresh = () => {
    if (!this.active) return
    if (this.request) {
      this.again = true
      return
    }
    if (this.scheduled) return
    this.scheduled = window.setTimeout(() => {
      this.scheduled = undefined
      void this.load()
    }, 14)
  }
  private load = async () => {
    const generation = this.generation
    const selected = this.snapshot.selected
    const request = (this.request = new AbortController())
    const timeout = window.setTimeout(() => request.abort('timeout'), heartbeatMs)
    try {
      const [home, item] = await Promise.all([
        client.home(request.signal, this.snapshot.agentId),
        selected ? client.item(selected, undefined, request.signal) : undefined,
      ])
      if (!this.active || generation !== this.generation) return
      if (scope(home) !== this.key) {
        location.reload()
        return
      }
      if (home.cursor < this.cursor || (item && item.cursor < this.cursor)) {
        this.again = true
        return
      }
      this.cursor = Math.max(this.cursor, home.cursor, item?.cursor ?? 0)
      const now = this.snapshot.agentId
      const agentId =
        item?.task.agentId ?? (home.agents.some((a) => a.id === now && !a.archived) ? now : 'default')
      if (home.hasMore && now !== agentId && home.history?.agentId !== agentId) this.again = true
      if (item) {
        const live = item.turns.find((t) => t.id === item.task.active)
        for (const key of this.latest.keys())
          if (!live || key !== liveKey({ turnId: live.id, attempt: live.attempt }))
            this.latest.delete(key)
      }
      if (
        item &&
        this.watching !== item.task.id &&
        (item.task.active || item.turns.at(-1)?.pageFailures?.some((gap) => gap.retry))
      )
        this.connect(item.task.id)
      this.update({ home, item, loading: false, online: true, error: undefined, agentId })
    } catch (error) {
      if (
        !this.active ||
        generation !== this.generation ||
        (request.signal.aborted && request.signal.reason !== 'timeout')
      )
        return
      if (error instanceof RemoteError && error.status === 401) {
        void this.lost()
        return
      }
      if (error instanceof RemoteError && selected && (error.status === 404 || error.status === 400)) {
        this.select(undefined)
        return
      }
      this.update({
        online: false,
        loading: false,
        error: request.signal.reason === 'timeout' ? tr('主机没有响应，正在重试…') : message(error),
      })
    } finally {
      window.clearTimeout(timeout)
      if (this.request === request) {
        this.request = undefined
        if (this.again) {
          this.again = false
          this.refresh()
        }
      }
    }
  }
  private async lost() {
    try {
      const state = await client.pairStatus()
      if (state.state !== 'active') {
        this.stop()
        this.status(state)
        return
      }
    } catch {
      try {
        await client.session()
        this.refresh()
        return
      } catch {}
    }
    this.update({ online: false })
  }
  private connect(watch = this.watching) {
    this.watching = watch
    this.source?.close()
    this.lastActivity = Date.now()
    const events = (this.source = new EventSource(
      '/api/events?cursor=' + this.cursor + '&pages=1&watch=' + encodeURIComponent(watch),
    ))
    const current = () => this.active && this.source === events
    events.addEventListener('page-trial', (event) => {
      if (!current() || !watch || watch !== this.snapshot.selected) return
      const request = JSON.parse(event.data) as import('../../src/protocol/page.ts').PageRequest
      void import('../documents/try-page.ts')
        .then((m) => m.tryPage(client, request))
        .then((result) => {
          if (current()) return client.pageTrial(result)
        })
        .catch(() => {
          /* A disconnected or expired test cannot supersede a newer one. */
        })
    })
    events.addEventListener('heartbeat', (event) => {
      if (!current()) return
      this.lastActivity = Date.now()
      if (Number(event.data) > this.cursor) this.refresh()
    })
    events.onopen = () => {
      if (!current()) return
      this.lastActivity = Date.now()
      this.refresh()
    }
    events.onmessage = (raw) => {
      if (!current()) return
      this.lastActivity = Date.now()
      const event: WireEvent = JSON.parse(raw.data)
      if (event.type === 'revoked') {
        void this.lost()
        return
      }
      if (event.type === 'live' || event.type === 'append') {
        if (event.taskId === this.snapshot.selected) {
          const key = liveKey(event)
          const frame = decodeLive(this.latest.get(key), event)
          if (!frame) {
            this.connect()
            return
          }
          this.latest.set(key, frame)
          this.liveListeners.forEach((f) => f())
        }
        return
      }
      this.cursor = Math.max(this.cursor, event.cursor)
      this.refresh()
    }
    events.onerror = () => {
      if (!current()) return
      this.update({ online: false })
      this.refresh()
    }
  }
  start = () => {
    this.active = true
    this.connect()
    const back = () =>
      this.select(
        new URLSearchParams(location.hash.slice(1)).get('task') ?? undefined,
        undefined,
        false,
      )
    const reconnect = () => {
      if (!this.active) return
      this.request?.abort()
      this.connect()
      this.refresh()
    }
    const visible = () => {
      if (document.hidden) return
      if (Date.now() - this.lastActivity >= resumeIdleMs) reconnect()
      else this.refresh()
    }
    const resumed = (e: PageTransitionEvent) => {
      if (e.persisted) reconnect()
    }
    const offline = () => {
      if (this.snapshot.home.access === 'owner') return
      this.request?.abort()
      this.source?.close()
      this.update({ online: false })
    }
    window.addEventListener('popstate', back)
    window.addEventListener('pageshow', resumed)
    window.addEventListener('offline', offline)
    window.addEventListener('online', reconnect)
    document.addEventListener('visibilitychange', visible)
    const retry = window.setInterval(() => {
      if (!this.active) return
      if (
        this.source?.readyState === EventSource.CLOSED ||
        Date.now() - this.lastActivity >= staleStreamMs
      )
        reconnect()
      else if (!this.snapshot.online || this.source?.readyState !== EventSource.OPEN) this.refresh()
    }, 4500)
    this.refresh()
    return () => {
      window.clearInterval(retry)
      window.removeEventListener('popstate', back)
      window.removeEventListener('pageshow', resumed)
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', reconnect)
      document.removeEventListener('visibilitychange', visible)
      this.stop()
    }
  }
  stop = () => {
    this.active = false
    this.request?.abort()
    clearTimeout(this.scheduled)
    this.scheduled = undefined
    this.source?.close()
  }
}
const dormant = () => () => {}
export function useLive(session: Session, turnId: string, attempt: number, active = true) {
  const frame = useCallback(
    () => (active ? session.frame(liveKey({ turnId, attempt })) : undefined),
    [turnId, attempt, session, active],
  )
  return useSyncExternalStore(active ? session.subscribeLive : dormant, frame)
}
