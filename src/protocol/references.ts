import type { Resource } from './views.ts'
export type ExternalItem = {
  provider: 'github'
  kind: 'issue' | 'pull'
  repository: string
  number: number
  url: string
}
export type Snapshot = {
  id: string
  item: ExternalItem
  externalId: string
  title: string
  state: 'open' | 'closed' | 'merged' | 'unknown'
  checked: number
  updated?: string
  body: 'available' | 'empty' | 'unavailable'
  expected?: number
  comments: number
  discussion: 'empty' | 'read' | 'incomplete' | 'unavailable'
  resource: Resource
}
export type Reference = {
  id: string
  taskId: string
  revision: number
  active: boolean
  latest: Snapshot
  history: Snapshot[]
}
export function parseIssue(input: string): ExternalItem | undefined {
  const match =
    /^https:\/\/github\.com\/([a-z0-9-]{1,64})\/([a-z0-9_.-]{1,100})\/(issues|pull)\/([1-9]\d{0,9})\/?(?:[?#][^\s]*)?$/i.exec(
      input.trim(),
    )
  if (!match || /^\.+$/.test(match[2]!)) return
  const repository = match[1]!.toLowerCase() + '/' + match[2]!.toLowerCase()
  const kind = match[3]!.toLowerCase() === 'pull' ? 'pull' : 'issue'
  const number = Number(match[4])
  return {
    provider: 'github',
    kind,
    repository,
    number,
    url:
      'https://github.com/' + repository + '/' + (kind === 'issue' ? 'issues' : 'pull') + '/' + number,
  }
}
export function referenceLabel(s: Snapshot) {
  return s.item.repository + ' #' + s.item.number + ' · ' + (s.item.kind === 'pull' ? 'PR' : 'Issue')
}
export function coverageText(
  s: Pick<Snapshot, 'body' | 'discussion' | 'comments' | 'expected' | 'item'>,
) {
  const body = { available: '有正文', empty: '正文字段为空', unavailable: '未提供正文' }[s.body]
  const replies = {
    empty: '讨论列表为空',
    unavailable: '未能读取讨论',
    read: '已读 ' + s.comments + ' 条讨论',
    incomplete:
      '只读到 ' + s.comments + (s.expected !== undefined ? ' / ' + s.expected : '') + ' 条讨论',
  }[s.discussion]
  return [body, replies, s.item.kind === 'pull' ? '未查行内评审和检查结果' : '']
    .filter(Boolean)
    .join(' · ')
}
