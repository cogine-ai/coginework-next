import { createContext, useContext } from 'react'
import type { Action, Receipt } from '../src/protocol/commands.ts'
import type { Agent, Resource, Artifact } from '../src/protocol/views.ts'
import type { Session } from './state/session.ts'

export type WindowName =
  | 'activity'
  | 'agents'
  | 'methods'
  | 'channels'
  | 'schedules'
  | 'settings'
  | 'import'
  | 'models'
  | 'sources'
  | 'trace'
  | 'usage'
  | 'connect'
  | 'search'
  | 'archive'
  | 'goal'
  | 'extensions'
  | 'rename'
  | 'methodFromTask'
  | 'newSchedule'
export type Panel =
  | { type: 'files' }
  | {
      type: 'resource'
      resource: Resource
      point?: import('../src/protocol/material.ts').ReadPoint
      focusId?: string
    }
  | { type: 'artifact'; id: string; version?: number }
export type Desk = ReturnType<Session['get']> & {
  session: Session
  agent: Agent
  mobile: boolean
  canEdit: boolean
  owner: boolean
  nav: (id?: string, agentId?: string, panel?: Panel) => void
  modalTurn?: string
  modal: (name?: WindowName, turnId?: string) => void
  tool: (p?: Panel) => void
  toast: (s: string) => void
  send: (a: Action) => Promise<Receipt>
  act: (a: Action, notice?: string) => void
  showArtifact: (a: Artifact) => void
}
export const Workspace = createContext<Desk | null>(null)
export function useDesk() {
  const d = useContext(Workspace)
  if (!d) throw Error('Workspace unavailable')
  return d
}
