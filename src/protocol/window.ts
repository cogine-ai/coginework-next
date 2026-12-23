import { z } from './schema.ts'
import { id } from './commands.ts'

export const windowSearch = z.strictObject({
  query: z.string().trim().max(160).optional(),
  offset: z.int().min(0).max(1_000_000).optional(),
  choice: id.optional(),
  option: z.string().trim().max(120).optional(),
  optionOffset: z.int().min(0).max(1_000_000).optional(),
})
export type WindowSearch = z.infer<typeof windowSearch>
const control = z.strictObject({
  id,
  role: z.enum(['button', 'field', 'link', 'choice', 'toggle']),
  label: z.string().max(180),
  value: z.string().max(500).optional(),
  opens: z.boolean().optional(),
  expanded: z.boolean().optional(),
  editable: z.boolean().optional(),
  matches: z.int().nonnegative().optional(),
  nextOption: z.int().nonnegative().optional(),
  options: z.array(z.string().max(120)).max(30).optional(),
})
export const snapshotSchema = z.strictObject({
  title: z.string().max(160),
  document: z.string().min(1).max(180),
  body: z.string().max(8000),
  human: z.boolean().optional(),
  view: windowSearch.optional(),
  matches: z.int().nonnegative().optional(),
  next: z.int().nonnegative().optional(),
  clipped: z.boolean().optional(),
  unsupported: z.int().nonnegative().optional(),
  feedback: z.string().max(1000).optional(),
  readback: z
    .strictObject({
      control: id,
      label: z.string().max(180),
      status: z.enum(['matched', 'different', 'observed', 'unknown']),
      value: z.string().max(500).optional(),
    })
    .optional(),
  controls: z.array(control).max(80),
})
export type WindowSnapshot = z.infer<typeof snapshotSchema>
export const actSchema = z.strictObject({
  control: id,
  action: z.enum(['click', 'fill', 'select']),
  text: z.string().max(2000).optional(),
})
export type WindowAction = z.infer<typeof actSchema>
export const requestSchema = z.discriminatedUnion('action', [
  actSchema.extend({ id, before: snapshotSchema }),
  z.strictObject({ id, action: z.literal('focus') }),
  windowSearch.extend({ id, action: z.literal('inspect') }),
])
export type WindowRequest = { id: string; before?: WindowSnapshot } & (
  WindowAction | { action: 'focus' } | ({ action: 'inspect' } & WindowSearch)
)
export const windowResult = z.strictObject({
  state: z.enum(['ok', 'changed', 'closed', 'uncertain']),
  snapshot: snapshotSchema.optional(),
})
export type WindowResult = z.infer<typeof windowResult>
export const windowMessage = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('attach'),
    target: z.enum(['browser', 'desktop']),
    label: z.string().min(1).max(160),
  }),
  z.strictObject({ kind: z.literal('poll'), lease: id }),
  z.strictObject({ kind: z.literal('result'), lease: id, id, result: windowResult }),
  z.strictObject({ kind: z.literal('pause'), lease: id, paused: z.boolean() }),
  z.strictObject({ kind: z.literal('release'), lease: id }),
])
export type WindowMessage = z.infer<typeof windowMessage>
export type WindowResponse = { lease: string; paused: boolean; request?: WindowRequest }
