import type { LiveState } from '@earendil-works/pi-durable'
import type { ModelWait } from '../../protocol/views.ts'

// Expose only the activity, never the model's thinking, arguments or provider
// error. Attempt is the index within this generation, not an HTTP call count.
export function modelWait(
  state: LiveState,
  previous: ModelWait | undefined,
  now = Date.now(),
): ModelWait | undefined {
  const compact = state.compactions?.find((c) => c.blocking)
  const generation = state.generation
  const active = compact ?? generation
  if (!active) return
  const { attempt, retry } = active
  if (retry) {
    if (
      previous?.phase === 'retry' &&
      previous.attempt === attempt &&
      previous.until === retry.at &&
      previous.since === retry.from
    )
      return previous
    return { phase: 'retry', attempt, since: retry.from, until: retry.at }
  }
  const phase = compact
    ? 'compacting'
    : generation?.deferred
      ? 'deferred'
      : generation?.message?.content.some((c) => c.type === 'toolCall')
        ? 'arguments'
        : generation?.message?.content.some((c) => c.type === 'thinking')
          ? 'thinking'
          : 'answer'
  if (previous?.phase === phase && previous.attempt === attempt) return previous
  return { phase, attempt, since: now }
}
