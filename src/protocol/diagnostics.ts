import type { Action } from './commands.ts'
import type { Delivery } from './channels.ts'
import type { Publication, Request, Step, Turn, TurnStatus } from './views.ts'

// A deliberately small vocabulary: no text, file paths, tool arguments, model
// responses, channel accounts, bearer values or provider logs in exported data.
export type Source = 'local' | 'remote' | 'mcp' | 'acp' | 'channel' | 'goal' | 'schedule'
export type Milestone =
  | { kind: 'received'; via: Source; queued: boolean }
  | { kind: 'command'; action: Action['kind']; reference: string; via: Source }
  | { kind: 'start'; local: boolean }
  | { kind: 'joined'; resumed: boolean }
  | { kind: 'text'; via: 'stream' | 'result' | 'recovered' }
  | { kind: 'step'; tool: string; state: Step['status']; reference: string }
  | { kind: 'waiting'; reason: Request['kind'] }
  | { kind: 'applied' | 'repair' }
  | { kind: 'end'; state: TurnStatus; verified?: boolean }
export type Stamp = { at: number; attempt?: number; revision?: number }
export type Stage = Stamp & Milestone
export type Finding =
  | Stage
  | (Stamp &
      (
        | { kind: 'effect'; state: import('./views.ts').ActionReceipt['state']; reference: string }
        | { kind: 'output'; version: number; tag: string; reference: string }
        | { kind: 'copy'; state: Publication['state']; version: number; reference: string }
        | {
            kind: 'delivery'
            item: Delivery['kind']
            state: Delivery['state']
            sends: number
            manual: boolean
            version?: number
          }
      ))
export type Diagnostics = {
  version: 1
  taskId: string
  turnId: string
  source: 'history' | 'import' | 'live' | 'untracked'
  status: TurnStatus
  attempt: number
  revision: number
  required?: Turn['required']
  correction?: 'received' | 'applied' | 'missed'
  pending: number
  started?: number
  queueMs?: number
  firstTextMs?: number
  firstActionMs?: number
  firstEvidenceMs?: number
  repeatedFailures?: number
  repeatedWaitMs?: number
  decisions?: number
  elapsedMs?: number
  events: Finding[]
  limited: boolean
  measured: number
}
