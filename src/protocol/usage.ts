import type { Usage } from './views.ts'

// Pi counts prompt cache hits and writes separately. Reasoning belongs to output.
export function tokens(usage: Pick<Usage, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>) {
  return usage.input + usage.output + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
}
export type Run = {
  id: string
  taskId: string
  turnId: string
  attempt: number
  agentId: string
  model: string
  started: number
  finished?: number
  partial?: boolean
  usage?: Usage
  status: 'running' | 'done' | 'failed' | 'stopped'
}
export type ModelTotals = {
  model: string
  attempts: number
  failed: number
  stopped: number
  missing: number
  partial: number
  unpriced: number
  usage?: Usage
}
export type UsageReport = {
  from: number
  to: number
  models: ModelTotals[]
  recent: (Run & { title: string })[]
}
