import { z } from './schema.ts'
import type { ModelInfo } from './views.ts'

const modelId = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\s\u0000-\u001f]+$/)
const secret = z
  .string()
  .trim()
  .max(4096)
  .regex(/^[\x20-\x7E]*$/)
const address = z
  .url({ protocol: /^https?$/ })
  .max(1024)
  .refine((input) => {
    const url = new URL(input)
    return !url.username && !url.password && !url.search && !url.hash
  })
  .transform((input) => new URL(input).href.replace(/\/+$/, ''))
const connectionId = z.string().regex(/^endpoint-[0-9a-f-]{36}$/)
const endpoint = {
  name: z.string().trim().min(1).max(60),
  baseUrl: address,
  model: modelId,
  vision: z.boolean(),
  window: z.int().min(8192).max(2000000),
}
export const savedModel = z.strictObject({ ...endpoint, id: connectionId, apiKey: secret.optional() })
export const discovery = z.strictObject({ baseUrl: address, apiKey: secret.optional() })
export const changeModels = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('add'),
    revision: z.int(),
    ...endpoint,
    apiKey: secret.optional(),
    prefer: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('prefer'), revision: z.int(), model: z.string().max(180) }),
  z.strictObject({ kind: z.literal('remove'), revision: z.int(), id: connectionId }),
  z.strictObject({ kind: z.literal('key'), revision: z.int(), id: connectionId, apiKey: secret }),
  z.strictObject({ kind: z.literal('refresh'), revision: z.int() }),
])
export type Configure = z.infer<typeof changeModels>
export type Probe = z.infer<typeof discovery>
export type Connection = Omit<z.infer<typeof savedModel>, 'apiKey'> & { hasKey: boolean }
export type ModelSettings = {
  revision: number
  list: ModelInfo[]
  preferred: string
  connections: Connection[]
  localDiscovery: boolean
  disabled?: string
}
