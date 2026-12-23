import type { Pulse } from './views.ts'

// Scoped SSE subscribers get the current answer once per connection, then
// additions counted in JS UTF-16 code units. Durable messages remain untouched.
export type Live = Extract<Pulse, { type: 'live' }>
type Addition = Omit<Live, 'type'> & { type: 'append'; from: number }
type Snapshot = Live & { sampledAt?: number }
export type WireEvent = Exclude<Pulse, Live> | Snapshot | Addition
const sameRun = (a: Live, b: Live | Addition) =>
  a.taskId === b.taskId &&
  a.turnId === b.turnId &&
  a.attempt === b.attempt &&
  (a.revision ?? 0) === (b.revision ?? 0)
export function encodeLive(previous: Live | undefined, next: Live): Live | Addition {
  if (
    next.modelWait ||
    next.saving ||
    !previous ||
    !previous.text ||
    !sameRun(previous, next) ||
    !next.text.startsWith(previous.text)
  )
    return next
  return {
    ...next,
    type: 'append',
    from: previous.text.length,
    text: next.text.slice(previous.text.length),
  }
}

export function decodeLive(
  previous: Live | undefined,
  next: Snapshot | Addition,
  now = Date.now(),
): Live | undefined {
  if (next.type === 'live') {
    if (!next.modelWait || next.sampledAt === undefined) return next
    // Preserve elapsed time across reconnects, even on a phone with a skewed clock.
    const { sampledAt, modelWait: wait, ...frame } = next
    const offset = now - sampledAt
    return {
      ...frame,
      modelWait: {
        ...wait,
        since: wait.since + offset,
        ...(wait.until !== undefined ? { until: wait.until + offset } : {}),
      },
    }
  }
  if (!previous || !sameRun(previous, next) || previous.text.length !== next.from) return
  const { from: _from, ...frame } = next
  return { ...frame, type: 'live', text: previous.text + next.text }
}
