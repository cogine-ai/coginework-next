import type { Translations } from './language.ts'
// On a healthy, quiet connection the host emits a named event every 12s.
// Allow transport jitter, then rebuild a foreground stream after one missed
// heartbeat or an unattended stream after two.
export const heartbeatMs = 12000
export const resumeIdleMs = heartbeatMs + 5000
export const staleStreamMs = heartbeatMs * 2 + 5000

export const activityPageSize = 24

export type ActiveTask = {
  taskId: string
  agentId: string
  title: string
  updated: number
  kind: 'running' | 'question' | 'permission' | 'reconcile' | 'pending' | 'review' | 'queue' | 'partial'
  detail?: string
  translations?: Translations<{ detail?: string; targets?: string[] }>
  targets?: string[]
  nextAction?: 'host' | 'resume'
  requestId?: string
  decision?: import('./decisions.ts').Decision
}
export type ActivityPage = {
  rows: ActiveTask[]
  total: number
  needsInput: number
  offset: number
}
