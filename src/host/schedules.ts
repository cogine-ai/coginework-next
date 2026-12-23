import { recipeProblem } from '../protocol/analysis.ts'
import { CronExpressionParser } from 'cron-parser'
import type { ActionOf, Receipt } from '../protocol/commands.ts'
import type { Schedule, Task, Turn } from '../protocol/views.ts'
import { sourceBytes, stash } from './files/resources.ts'
import { basename } from 'node:path'
import { admitWatch, startWatch, settleWatch } from './observations.ts'
import { type Hit } from '../protocol/watch.ts'
import { Store, key, digest, stable } from './store.ts'
import { selectedMethod, currentAgent } from './agents.ts'
import { check, WorkError } from './errors.ts'
import { resolveModel, type Catalog } from './runtime/models.ts'

export function nextTime(cron: string, timezone: string, after: number) {
  check(
    cron.trim().split(/\s+/).length === 5,
    'invalid_schedule',
    '周期需要五个字段，最小单位为分钟',
    422,
  )
  try {
    new Intl.DateTimeFormat('zh-CN', { timeZone: timezone })
    return CronExpressionParser.parse(cron, { tz: timezone, currentDate: new Date(after) })
      .next()
      .getTime()
  } catch {
    throw new WorkError('invalid_schedule', '请检查执行周期或时区', 422)
  }
}
export function changeSchedule(
  db: Store,
  catalog: Catalog,
  action: ActionOf<'schedule.save' | 'schedule.remove'>,
): Receipt {
  const old = action.scheduleId ? db.require('schedules', action.scheduleId) : undefined
  check((old?.revision ?? 0) === action.revision, 'conflict', '计划已修改，请刷新后再试')
  if (action.kind === 'schedule.remove') {
    db.remove('observations', action.scheduleId)
    db.remove('schedules', action.scheduleId)
    return { entityId: action.scheduleId }
  }
  const { kind: _, scheduleId, sampleHash, ...data } = action
  const id = scheduleId ?? key()
  const rule = data.source?.watch
  check(!rule || data.source?.whenChanged, 'invalid_schedule', '按对象观察需要开启有变化才执行。', 422)
  const agent = currentAgent(db, data.agentId)
  const method = selectedMethod(db, data.agentId, data.methodId, data.methodRevision)
  if (data.enabled && method?.recipe) {
    const issue = recipeProblem(
      data.text,
      data.source ? [data.source.path] : [],
      (data.model ?? agent.model ?? catalog.preferred) === 'workbench',
    )
    check(!issue, 'bad_table_method', issue, 422)
  }
  if (data.model) resolveModel(catalog, data.model)
  const now = Date.now()
  check(Boolean(data.cron) !== Boolean(data.runAt), 'invalid_schedule', '请指定一个执行时间或周期', 422)
  check(!data.runAt || !data.enabled || data.runAt > now, 'past', '请选择未来的时间', 422)
  check(
    !data.source?.whenChanged || data.cron,
    'invalid_schedule',
    '只有周期计划可以按文件变化触发',
    422,
  )
  const next = data.runAt ?? nextTime(data.cron!, data.timezone, now)
  const samePath =
    data.source && data.source.rootId === old?.source?.rootId && data.source.path === old.source.path
  const sameWatch = samePath && stable(old?.source?.watch) === stable(rule)
  const reset = !!rule && (!sameWatch || (!old?.enabled && !old?.sourceWait))
  let lastHash = sameWatch ? old?.lastHash : undefined
  if (!sameWatch && old?.source?.watch) db.remove('observations', id)
  if (data.enabled && data.source) {
    const bytes = sourceBytes(db, data.source.rootId, data.source.path)
    const hash = digest(bytes)
    check(!sampleHash || sampleHash === hash, 'stale_sample', '预览后观测文件变了，请重新核对样本。')
    if (rule && (reset || !db.get('observations', id)))
      startWatch(db, id, data.source.path, bytes, rule)
    if (!lastHash || !old?.source?.whenChanged || (!old.enabled && !old.sourceWait)) lastHash = hash
  }
  // A running occurrence still owns its receipt after editing the plan.
  // It must neither start the edited plan as a retry nor advance its cursor.
  const changed =
    old &&
    (reset ||
      stable(old.source?.watch) !== stable(rule) ||
      old.source?.whenChanged !== data.source?.whenChanged ||
      old.source?.rootId !== data.source?.rootId ||
      old.source?.path !== data.source?.path ||
      old.text !== data.text ||
      old.agentId !== data.agentId ||
      old.model !== data.model ||
      old.methodId !== data.methodId ||
      old.methodRevision !== data.methodRevision ||
      old.routeId !== data.routeId ||
      old.runAt !== data.runAt)
  const last = old?.last ? { ...old.last } : undefined
  if (last?.state === 'retry') last.state = 'failed'
  if (changed && last) last.superseded = true
  const row: Schedule = {
    ...data,
    id,
    last,
    lastHash,
    observedHash: sameWatch && old?.enabled ? old.observedHash : lastHash,
    success: !changed ? old?.success : undefined,
    checkedAt: sameWatch && !reset ? old?.checkedAt : undefined,
    revision: data.revision + 1,
    next: data.enabled ? next : null,
  }
  db.put('schedules', row, row.agentId, row.enabled ? 'on' : 'off')
  return { entityId: row.id, revision: row.revision }
}

/** Called inside the same write as admission. Take a single snapshot of the file, never the entire directory. */
export function scheduleInput(
  db: Store,
  row: Schedule,
  now: number,
  manual: boolean,
  retry: boolean,
): { files: string[]; hit?: Hit } | null {
  if (!row.source) return { files: [] }
  const { rootId, path, whenChanged } = row.source
  const bytes = sourceBytes(db, rootId, path)
  const hash = digest(bytes)
  const unchanged = hash === row.observedHash && !row.sourceWait && !row.last?.superseded
  row.checkedAt = now
  row.observedHash = hash
  if (row.sourceWait) {
    if (row.last?.error === row.sourceWait) delete row.last.error
    delete row.sourceWait
    row.enabled = true
    row.revision++
  }
  if (row.source.watch) {
    if (!manual && !retry && unchanged) return null
    return admitWatch(db, row.id, path, bytes, row.source.watch, manual)
  }
  if (!manual && whenChanged) {
    if (row.lastHash === hash && !retry) return null
    if (
      !retry &&
      !row.last?.superseded &&
      row.last?.hash === hash &&
      row.last.state &&
      row.last.state !== 'done'
    )
      return null
    if (retry && row.last?.hash !== hash && row.lastHash === hash) return null
  }
  const ref = stash(db, basename(path), bytes, { rootId, path })
  if (!db.get('resources', ref.id)) db.put('resources', ref, rootId)
  return { files: [ref.id] }
}

export function saveSchedule(db: Store, row: Schedule) {
  db.put('schedules', row, row.agentId, row.enabled || row.sourceWait || row.retryAt ? 'on' : 'off')
}

export function unavailable(db: Store, saved: Schedule, time: number, error: unknown) {
  const row = structuredClone(saved)
  const message = error instanceof WorkError ? error.message : '执行计划失败，请核对配置。'
  const wait =
    row.source &&
    row.cron &&
    error instanceof WorkError &&
    ['missing_file', 'missing_directory', 'changed_file', 'bad_watch'].includes(error.code)
  if (wait) {
    if (!row.sourceWait) row.revision++
    row.sourceWait = message
    row.next = nextTime(row.cron!, row.timezone, time)
    if (row.retryAt) row.retryAt = row.next
    if (!row.last?.error) row.last = { ...row.last, time: row.last?.time ?? time, error: message }
  } else {
    row.revision++
    row.last = { ...row.last, time, error: message, state: 'failed' }
    delete row.retryAt
    delete row.sourceWait
    row.next = null
  }
  row.enabled = false
  saveSchedule(db, row)
}

const readOnly = new Set([
  'read_material',
  'search_workspace',
  'workspace_files',
  'recall',
  'read_skill',
  'find_skills',
  'more_tools',
  'analyze_table',
  'select_rows',
  'summarize_table',
])
function transient(turn: Turn) {
  return /\b(?:408|429|50[0234]|ETIMEDOUT|ECONNRESET|EAI_AGAIN|timeout|timed out|service unavailable|too many requests|rate limit(?:ed)?|overloaded)\b|服务暂时不可用|请求超时|请求过于频繁/iu.test(
    turn.error ?? '',
  )
}
function safeToReplay(db: Store, turn: Turn) {
  return (
    !turn.correction &&
    !turn.requests.length &&
    !turn.reply.trim() &&
    !turn.verified &&
    !turn.delegations?.length &&
    !turn.workspace?.some((w) => w.files.length) &&
    turn.steps.every((s) => readOnly.has(s.name)) &&
    !db.list('effects', 'AND parent=? LIMIT 1', turn.id).length
  )
}

export function needsReconciliation(db: Store, last: Schedule['last']) {
  return (
    !!last?.turnId &&
    !!db.list('effects', "AND parent=? AND state IN ('issued','unknown','queued') LIMIT 1", last.turnId)
      .length
  )
}

// The occurrence survives one delayed retry. A task, an occurrence and an
// input version have different lifetimes. Settle only the matching admission.
export function settleSchedule(db: Store, task: Task, turn: Turn) {
  if (!turn.schedule) return
  const row = db.get('schedules', turn.schedule.id)
  const last = row?.last
  if (!row || !last) return
  if (last.turnId !== turn.id || last.occurrence !== turn.schedule.occurrence) {
    if (turn.schedule.hit && turn.status === 'done' && task.status === 'done')
      settleWatch(db, row, turn.id, true)
    return
  }
  delete row.retryAt
  delete last.error
  if (turn.status === 'running' || turn.status === 'waiting') {
    last.state = 'active'
    if (turn.attempt > 1) last.manual = true
  } else if (turn.status === 'done' && task.status === 'done') {
    last.state = 'done'
    if (
      !last.superseded &&
      last.hash &&
      row.source &&
      (row.source.watch
        ? settleWatch(db, row, turn.id, true)
        : row.source.rootId === db.get('resources', turn.files[0]!)?.rootId &&
          row.source.path === db.get('resources', turn.files[0]!)?.path)
    )
      row.lastHash = last.hash
    if (!last.superseded)
      row.success = { hash: last.hash, time: turn.finished ?? Date.now(), taskId: task.id }
  } else if (needsReconciliation(db, last)) {
    last.state = 'attention'
    last.error = '有操作等待回执，请先核对上次任务。'
  } else if (turn.status === 'failed') {
    last.state = 'failed'
    last.error = turn.error?.slice(0, 220) || '上次未完成'
    if (
      !last.superseded &&
      !last.retried &&
      !last.manual &&
      !row.routeId &&
      (row.enabled || row.completed) &&
      transient(turn) &&
      safeToReplay(db, turn) &&
      !task.archived
    ) {
      // Use the next regular wakeup if it comes sooner. Never catch up
      // with two submissions or extrapolate a newer file from older bytes.
      row.retryAt = Math.min(
        row.next ?? Infinity,
        Math.max(last.time, turn.finished ?? Date.now()) + 90_000,
      )
      last.state = 'retry'
    }
  } else {
    last.state = turn.status === 'stopped' ? 'stopped' : 'attention'
    last.error = turn.status === 'stopped' ? '上次已停止' : '上次有事项待处理'
  }
  if (!last.superseded && last.hit && last.state && !['active', 'retry', 'done'].includes(last.state))
    settleWatch(db, row, turn.id, false)
  saveSchedule(db, row)
}
