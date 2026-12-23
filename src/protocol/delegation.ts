import { z } from './schema.ts'
import { commandSchema, id, type Address } from './commands.ts'
import type { Agent, ModelInfo } from './views.ts'

// The local launcher selects this scope. Model-provided tool arguments never select it.
export const delegation = z.strictObject({
  via: z.enum(['mcp', 'acp']),
  client: id.max(64),
  workspace: z.boolean().default(false),
})
export type Delegation = z.infer<typeof delegation>
export type DirectoryInfo = Address & {
  agents: Pick<Agent, 'id' | 'name'>[]
  models: ModelInfo[]
  preferred: string
}
export type EditorSession = {
  id: string
  cwd: string
  origin: string
  taskId?: string
  created: number
}
export type EditorSessions = {
  sessions: { sessionId: string; cwd: string; title?: string; updatedAt: string }[]
  nextCursor?: string
}
export type TurnProgress = {
  turn: Pick<
    import('./views.ts').Turn,
    | 'id'
    | 'status'
    | 'attempt'
    | 'steps'
    | 'requests'
    | 'reply'
    | 'verified'
    | 'usage'
    | 'error'
    | 'actions'
    | 'outcome'
  >
  token: string
}
const cwd = z.string().min(1).max(4096)
const positive = z.int().positive()
const offset = z.int().nonnegative().default(0)
export const delegatedRequest = z.strictObject({
  scope: delegation,
  call: z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('home') }),
    z.strictObject({ op: z.literal('list'), q: z.string().max(128), archived: z.boolean(), offset }),
    z.strictObject({ op: z.literal('item'), taskId: id, before: positive.optional() }),
    z.strictObject({ op: z.literal('receipt'), requestId: id.min(8) }),
    z.strictObject({ op: z.literal('command'), command: commandSchema, sessionId: id.optional() }),
    z.strictObject({ op: z.literal('session'), cwd, sessionId: id.optional() }),
    z.strictObject({ op: z.literal('sessions'), cwd: cwd.optional(), before: positive.optional() }),
    z.strictObject({ op: z.literal('progress'), taskId: id, turnId: id, token: id.optional() }),
    z.strictObject({ op: z.literal('preview'), taskId: id, artifactId: id, version: positive, offset }),
  ]),
})
export type DelegatedCall = z.input<typeof delegatedRequest>['call']
