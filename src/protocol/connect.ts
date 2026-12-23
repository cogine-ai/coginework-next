import { z } from './schema.ts'
import { id } from './commands.ts'
export const rights = z.enum(['control', 'view'])
const deviceLabel = z.string().trim().min(1).max(80)
const operationGrant = z.strictObject({
  server: z.string().regex(/^[a-zA-Z0-9_-]{1,42}$/),
  tool: z.string().min(1).max(256),
  version: z.string().regex(/^[a-f0-9]{16}$/),
})
const expectedDevice = z.strictObject({ state: z.enum(['pending', 'active']), label: deviceLabel })
export const adminAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('invite'), access: rights }),
  z.strictObject({ kind: z.literal('approve'), deviceId: id, access: rights }),
  z.strictObject({
    kind: z.literal('rename'),
    deviceId: id,
    label: deviceLabel,
    expected: expectedDevice.extend({ state: z.literal('active') }),
  }),
  z.strictObject({ kind: z.literal('revoke'), deviceId: id, expected: expectedDevice.optional() }),
  z.strictObject({
    kind: z.literal('approvals'),
    deviceId: id,
    expected: expectedDevice.extend({ state: z.literal('active') }),
    revision: z.int().nonnegative(),
    scopes: z.array(operationGrant).max(64),
  }),
  z.strictObject({ kind: z.literal('pause'), paused: z.boolean() }),
])
export const claim = z.strictObject({
  code: z.string().min(8).max(100),
  label: deviceLabel,
  installation: z.string().regex(/^[0-9a-f]{64}$/),
})
export type Admin = z.infer<typeof adminAction>
export type Claim = z.infer<typeof claim>
export type Device = {
  approvals?: import('./decisions.ts').OperationGrant[]
  approvalRevision?: number
  id: string
  label: string
  state: 'pending' | 'active'
  check: string
  access: 'control' | 'view'
  expires: number
  created: number
}
export type Network = { name: string; address: string }
export type RouteCheck = { address: string; ok: boolean; elapsedMs: number }
export type ConnectView = {
  relay?: true
  address?: string
  paused: boolean
  devices: Device[]
  temporary?: boolean
  networks?: Network[]
}
export type Invitation = { url: string; code: string; expires: number }
export type PairStatus =
  | { state: 'required' | 'paused' | 'revoked' | 'expired' }
  | { state: 'pending' | 'active'; device: Device }
