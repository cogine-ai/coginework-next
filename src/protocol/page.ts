import type { Translations } from './language.ts'
import { z } from 'zod'

// Reader data lives outside task threads, revisions, downloads and model input.
export const maxPageBytes = 6_000_000
export const maxProgressBytes = 256 * 1024
export const isPage = (name: string) => /\.html?$/i.test(name)
export const pageEntries = z
  .array(z.tuple([z.string().max(1024), z.string().max(maxProgressBytes)]))
  .max(512)
  .refine(
    (rows) =>
      new Set(rows.map(([k]) => k)).size === rows.length &&
      new TextEncoder().encode(JSON.stringify(rows)).length <= maxProgressBytes,
  )
export const progressUpdate = z.strictObject({
  revision: z.number().int().nonnegative(),
  entries: pageEntries,
})
export type PageEntries = z.infer<typeof pageEntries>
export const pageWrite = z.union([
  progressUpdate,
  z.strictObject({
    choice: z.enum(['resume', 'copy', 'empty']),
    from: z.number().int().positive(),
    revision: z.number().int().positive(),
  }),
])
export type PageWrite = z.infer<typeof pageWrite>
export interface PageCarry {
  from: number
  revision: number
  compatible: boolean
  detail: string
  translations?: Translations<{ detail: string }>
  rename?: { from: string; to: string }
}
export type PageProgress = z.infer<typeof progressUpdate> & { carry?: PageCarry; resumedFrom?: number }
export type PageAddress = { artifactId: string; version: number }

// A trial is an operation on a scratch copy, never a command in the host.
export type PageStep = {
  target: string
  fill?: string
  expect?: string
  checked?: boolean
}
export type PageAction = PageStep & {
  next?: PageStep[]
  reopen?: boolean
}
export type PageRequest = { id: string; fileId: string; action?: PageAction }
// Only the private trial frame can supply these snippets. They show what
// changed, not whether a user requirement was satisfied.
export const pageSample = z.strictObject({
  step: z.number().int().min(1).max(4),
  before: z.string().max(160),
  after: z.string().max(160),
  already: z.literal(true).optional(),
  onReopen: z.string().max(160).optional(),
})
export type PageSample = z.infer<typeof pageSample>
// Display names come from the controls actually operated. Action targets
// remain unchanged for replays, including CSS and id-based references.
export const controlNames = z.array(z.string().min(1).max(100)).min(1).max(4)
export const pageResponse = z.strictObject({
  id: z.string().uuid(),
  state: z.enum(['opened', 'observed', 'passed', 'failed', 'unavailable']),
  sample: pageSample.optional(),
  controls: controlNames.optional(),
  detail: z.string().max(500),
  // Only set after a second, fresh frame confirmed the result at both sizes.
  reopened: z.literal(true).optional(),
  completed: z.number().int().min(1).max(4).optional(),
  // Only after an action ran but the expected state was absent. Trial input
  // and text come from the scratch frame, never the reader's open instance.
  observed: z.string().max(160).optional(),
})
export type PageResponse = z.infer<typeof pageResponse>
export type PageTrial = Omit<PageResponse, 'id' | 'reopened' | 'completed'> & {
  action?: PageAction
  pending?: string
}
