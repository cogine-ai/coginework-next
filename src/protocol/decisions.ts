import type { Home, Request } from './views.ts'

export type OperationGrant = { server: string; tool: string; version: string }
export type Decision = OperationGrant & { kind: 'connector' }
type Recipient = Pick<Home, 'access' | 'device'>
type DecisionView = { kind: string; decision?: Decision }

export function sameOperation(left: OperationGrant, right: OperationGrant) {
  return left.server === right.server && left.version === right.version && left.tool === right.tool
}
export function mayAnswer({ access, device }: Recipient, q: DecisionView) {
  if (access === 'owner') return true
  if (access !== 'control') return false
  if (q.kind === 'question') return true
  const target = q.decision
  return (
    q.kind === 'permission' &&
    target?.kind === 'connector' &&
    !!device?.approvals?.some((grant) => sameOperation(grant, target))
  )
}
export function requestLabel(home: Recipient, request: DecisionView) {
  if (request.kind === 'question')
    return mayAnswer(home, request) ? '需要你回复' : '请在主机或控制端回复'
  if (mayAnswer(home, request)) return home.access === 'owner' ? '请在主机确认' : '可在本机确认'
  return '请在主机确认'
}
export function openQuestion(q: Request, revision: number, status: string) {
  return (
    q.answer === undefined && q.revision === revision && (status === 'waiting' || status === 'running')
  )
}

export function availableOperations(extensions: Home['extensions']) {
  return extensions.flatMap((e) =>
    e.source === 'mcp' && e.available && e.version && (!e.temporary || e.temporary.active)
      ? (e.approvalTools ?? []).map((tool) => ({ server: e.id, version: e.version!, tool }))
      : [],
  )
}
export function sameGrants(a: OperationGrant[], b: OperationGrant[]) {
  return a.length === b.length && a.every((x) => b.some((y) => sameOperation(x, y)))
}
