import type { UsageState } from '@earendil-works/pi-durable'
import { tokens } from '../../protocol/usage.ts'
import type { Usage } from '../../protocol/views.ts'

type Baseline = Pick<Usage, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'reasoning'> & {
  cost: number
}
function count(n: number | undefined) {
  return n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : 0
}

export function meter(state: Pick<UsageState, 'models'> | undefined) {
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: 0 }
  for (const part of Object.values(state?.models ?? {})) {
    total.input += count(part.input)
    total.output += count(part.output)
    total.cacheRead += count(part.cacheRead)
    total.cacheWrite += count(part.cacheWrite)
    total.reasoning += count(part.reasoning)
    if (Number.isFinite(part.cost.total) && part.cost.total > 0) total.cost += part.cost.total
  }
  return total
}

// A conversation can span many models and thousands of turns. Subtract the
// snapshot taken atomically with admission, never a prior turn's display data.
export function difference(
  now: ReturnType<typeof meter>,
  before: Baseline | undefined,
): Usage | undefined {
  if (!before) return
  const delta: Usage = {
    input: count(now.input - before.input),
    output: count(now.output - before.output),
  }
  for (const field of ['cacheRead', 'cacheWrite', 'reasoning'] as const) {
    const base = before[field]
    if (base !== undefined && now[field] > base) delta[field] = now[field] - base
    if (base === undefined && now[field] > 0) delta.partial = true
  }
  if (!tokens(delta)) return
  if (now.cost > before.cost) delta.cost = now.cost - before.cost
  return delta
}
