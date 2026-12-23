import { nextReading } from './continuation.ts'
import { tokens } from '../protocol/usage.ts'
import { localTools } from './runtime/models.ts'
import type { ActionOf } from '../protocol/commands.ts'
import type { Task, Turn, Goal, Progress } from '../protocol/views.ts'
import { Store, key, stable } from './store.ts'
import { check } from './errors.ts'

export function goalAction(
  db: Store,
  task: Task,
  a: ActionOf<'goal.close' | 'goal.set' | 'goal.continue'>,
) {
  const turn = task.active ? db.require('turns', task.active) : undefined
  const existing = task.goal
  if (a.kind === 'goal.set') {
    check(!existing || ['met', 'stopped'].includes(existing.state), 'existing_goal', '请先结束原有目标')
    check(!turn, 'busy', '请等本轮结束后再设定新目标')
    task.goal = {
      id: key(),
      text: a.text,
      target: a.target,
      attempts: 0,
      limit: a.limit,
      reviewTokens: a.reviewTokens,
      state: 'active',
      revision: 1,
    }
    return !!a.automatic
  }
  check(
    existing?.id === a.goalId && ['active', 'review'].includes(existing.state),
    'goal_closed',
    '目标已结束或已变更',
  )
  check((existing.revision ?? 0) === a.revision, 'changed', '目标有新进展，请核对后再试')
  existing.revision = a.revision + 1
  if (a.kind === 'goal.close') {
    if (a.verdict === 'accept') {
      check(!turn, 'busy', '请等本轮结束后再确认达成')
      check(a.evidence.trim(), 'missing_evidence', '请填写验收依据')
    }
    if (a.verdict === 'stop' && turn?.goal?.id === existing.id) {
      db.turn({ ...turn, status: 'stopping' })
      task.paused = true
    }
    existing.state = a.verdict === 'accept' ? 'met' : 'stopped'
    existing.evidence = a.evidence
    delete existing.reason
    return false
  }
  check(!turn, 'busy', '请先等待当前工作完成')
  if (a.more) {
    check(existing.limit + a.more <= 20, 'budget', '一个目标最多尝试 20 次，请验收或结束后设定新目标')
    existing.limit += a.more
  }
  check(existing.attempts < existing.limit, 'budget', '已达到次数上限，请核对进展并明确追加次数')
  if (existing.reviewTokens) existing.lastReview = existing.usedTokens ?? 0
  existing.state = 'active'
  delete existing.reason
  return true
}

export function goalStarted(task: Task, turn: Turn, automatic: boolean) {
  delete turn.goal
  const g = task.goal
  if (!g || g.state !== 'active' || g.attempts >= g.limit) return
  g.revision = (g.revision ?? 0) + 1
  turn.goal = { id: g.id, ordinal: ++g.attempts, automatic }
  delete g.reason
}
function pendingEffect(db: Store, taskId: string) {
  return db.sql
    .prepare(
      `SELECT 1 FROM items WHERE bucket='effects' AND state IN ('issued','unknown','queued') AND json_extract(body,'$.taskId')=? LIMIT 1`,
    )
    .get(taskId)
}
export function goalMessage(db: Store, task: Task, extra?: string) {
  const goal = task.goal!
  check(!task.paused && !task.active, 'busy', '请先处理等待中的消息')
  check(!pendingEffect(db, task.id), 'unknown', '请先核对未确认的外部操作')
  check(task.model !== 'workbench', 'model_required', '自主推进需要选择对话模型')
  return [
    goal.attempts ? '继续完成目标' : '开始执行目标',
    goal.text,
    goal.progress && '上次进展（工作记录）\n' + JSON.stringify(goal.progress),
    extra,
  ]
    .filter(Boolean)
    .join('\n')
}

export function progressFor(result: Progress['result'], evidence: string, next?: string): Progress {
  const detail = evidence.trim()
  check(detail && detail.length <= 1200, 'missing_progress', '请简要说明已核对的进展或当前阻塞')
  const step = next?.trim()
  check(result !== 'more' || step, 'missing_step', '继续时需要明确下一项可执行工作')
  return { result, evidence: detail, next: step || undefined }
}
function review(goal: Goal, reason: string) {
  goal.state = 'review'
  goal.reason = reason
  return false
}
// A model can propose more work. Only an explicit user delegation, a fresh
// observation and remaining budget can create another turn. Never self-accept.
export function goalFinished(
  db: Store,
  task: Task,
  turn: Turn,
  recovered: boolean,
  queued: boolean,
): boolean {
  const g = task.goal,
    attempt = turn.goal
  if (!g || attempt?.id !== g.id) return false
  const incomplete = turn.model !== localTools && (!turn.usage || turn.usage.partial)
  if (turn.usage) g.usedTokens = (g.usedTokens ?? 0) + tokens(turn.usage)
  if (incomplete) g.incomplete = (g.incomplete ?? 0) + 1
  if (g.state !== 'active') return false
  g.revision = (g.revision ?? 0) + 1
  if (turn.status !== 'done')
    return review(g, turn.status === 'stopped' ? '本轮已停止' : '本轮执行失败')
  if (
    task.status === 'unconfirmed' ||
    task.status === 'pending' ||
    turn.blocked?.some((b) => b.revision === turn.revision) ||
    task.status === 'not_applied'
  )
    return review(g, '请先核对本轮外部操作')
  const previous = g.progress
  if (attempt.automatic && !attempt.progress && !recovered && !queued && g.attempts < g.limit)
    attempt.progress = nextReading(db, turn)
  const current = attempt.progress
  if (current) g.progress = current
  if (current?.result === 'ready') return review(g, '助手已提交验收依据')
  if (current?.result === 'blocked') return review(g, '需要你补充信息或处理阻塞')
  if (g.attempts >= g.limit) return review(g, '已达到本次尝试上限')
  if (g.reviewTokens) {
    if (incomplete) return review(g, '模型用量报告不完整，请核对后继续')
    if ((g.usedTokens ?? 0) - (g.lastReview ?? 0) >= g.reviewTokens)
      return review(g, '达到用量复核点，已暂停自动推进')
  }
  if (!attempt.automatic) return false
  if (!current || turn.correction?.state === 'missed') return review(g, '需要确认下一步')
  if (
    previous &&
    stable([previous.evidence, previous.next]) === stable([current.evidence, current.next])
  )
    return review(g, '连续两次没有新的进展')
  if (pendingEffect(db, task.id)) return review(g, '请核对未确认的外部操作')
  if (recovered) return review(g, '主机已恢复，请确认后继续')
  if (queued) return review(g, '已优先处理你排队的消息')
  if (task.archived || task.paused) return review(g, '任务已暂停')
  return true
}
