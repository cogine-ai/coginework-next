import type { Resource } from './views.ts'
export type WorkspaceInterval = {
  rootId: string
  name: string
  before: string
  after: string
  limited: boolean
  files: {
    path: string
    patch?: Resource
    beforeFile?: Resource
    counterpart?: string
    status: 'added' | 'removed' | 'modified' | 'unavailable'
  }[]
}
export type Side = 'index' | 'working' | 'new'
export const sideLabels: Record<Side, string> = { index: '已暂存', working: '未暂存', new: '未跟踪' }
export type Change = { path: string; side: Side; status: string }
export type Changes = { branch: string; head: string; files: Change[]; more: boolean; omitted: number }
export type Patch = Change & {
  branch: string
  head: string
  hash: string
  text: string
  added: number
  deleted: number
}
