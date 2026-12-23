import type { ServerResponse } from 'node:http'
import { encodeLive, type Live, type WireEvent } from '../protocol/live.ts'
import type { Pulse } from '../protocol/views.ts'
import { heartbeatMs } from '../protocol/activity.ts'
import type { Store } from './store.ts'

// Bound updates to about 30 frames per second, without delaying the first text.
const windowMs = Math.ceil(1000 / 30)

/** Business changes carry invalidations. Live text is a replacement scoped to one turn and attempt.
 * A stalled client must rebuild from its bounded page, never buffer an unlimited token stream. */
export class Updates {
  private readonly recent: Extract<Pulse, { type: 'changed' }>[] = []
  private readonly clients = new Set<() => void>()
  private readonly db: Store
  private readonly stop: () => void
  constructor(db: Store) {
    this.db = db
    this.stop = db.subscribe((event) => {
      if (event.type !== 'changed') return
      this.recent.push(event)
      if (this.recent.length > 256) this.recent.shift()
    })
  }
  listen(
    res: ServerResponse,
    authorized: () => boolean,
    live: Iterable<Pulse>,
    cursor: number,
    watch: string | null = null,
  ) {
    const db = this.db
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    })
    res.flushHeaders()
    let closed = false
    let scheduled: ReturnType<typeof setTimeout> | undefined
    let previous: Live | undefined
    let pending: Live | undefined
    const off = db.subscribe(send)
    const timer = setInterval(() => {
      if (!authorized()) send({ type: 'revoked' })
      else if (!res.write('event: heartbeat\ndata: ' + db.cursor + '\n\n')) close()
    }, heartbeatMs)
    const close = () => {
      if (closed) return
      closed = true
      clearInterval(timer)
      clearTimeout(scheduled)
      off()
      this.clients.delete(close)
      res.end()
    }
    function send(event: Pulse) {
      if (closed) return
      if (event.type !== 'live') {
        if (pending && event.type !== 'revoked') flush()
        write(event)
        return
      }
      // Unscoped v1 clients understand replacements only. An empty watch is the task list.
      if (watch === null) return write(event)
      if (event.taskId !== watch) return
      pending = event
      if (
        !previous ||
        previous.turnId !== event.turnId ||
        previous.attempt !== event.attempt ||
        previous.revision !== event.revision ||
        previous.saving !== event.saving ||
        (!previous.text && event.text)
      )
        flush()
      else scheduled ??= setTimeout(flush, windowMs)
    }
    function flush() {
      clearTimeout(scheduled)
      scheduled = undefined
      if (!pending || closed) return
      const latest = pending
      pending = undefined
      if (
        latest.text === previous?.text &&
        latest.step === previous.step &&
        latest.revision === previous.revision &&
        latest.saving === previous.saving &&
        latest.modelWait === previous.modelWait &&
        latest.turnId === previous.turnId &&
        latest.attempt === previous.attempt
      )
        return
      write(encodeLive(previous, latest))
      previous = latest
    }
    function write(event: WireEvent) {
      if (closed) return
      if (!authorized()) event = { type: 'revoked' }
      if (event.type === 'live' && event.modelWait) event = { ...event, sampledAt: Date.now() }
      const id = 'cursor' in event ? 'id: ' + event.cursor + '\n' : ''
      const ok = res.write(id + 'data: ' + JSON.stringify(event) + '\n\n')
      if (event.type === 'revoked' || (!ok && res.writableLength > 768000)) close()
    }
    res.once('close', close)
    this.clients.add(close)
    const changes = this.recent.filter((row) => row.cursor > cursor)
    if (
      cursor > 0 &&
      cursor <= db.cursor &&
      changes.length === db.cursor - cursor &&
      changes.length <= 64
    ) {
      for (const row of changes) send(row)
    } else send({ type: 'reset', cursor: db.cursor })
    for (const frame of live) send(frame)
  }
  close() {
    this.stop()
    for (const close of this.clients) close()
  }
}
