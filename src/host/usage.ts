import type { Run, UsageReport, ModelTotals } from '../protocol/usage.ts'
import type { Task, Turn } from '../protocol/views.ts'
import type { Store } from './store.ts'
import { check } from './errors.ts'
import { localTools } from './runtime/models.ts'

function runId(id: string, attempt: number) {
  return id + '_' + attempt
}

export function beginRun(db: Store, task: Task, turn: Turn) {
  if (turn.model === localTools) return
  const id = runId(turn.id, turn.attempt)
  db.put(
    'runs',
    {
      id,
      taskId: task.id,
      agentId: task.agentId,
      turnId: turn.id,
      attempt: turn.attempt,
      model: turn.model,
      started: Date.now(),
      status: 'running',
    },
    task.id,
    'running',
  )
}

export function missingUsage(db: Store, turnId: string, attempt: number) {
  const record = db.get('runs', runId(turnId, attempt))
  if (record && !record.partial && record.status === 'running')
    db.write(() =>
      db.put('runs', { ...record, partial: true }, record.taskId, record.status, record.started),
    )
}

export function endRun(db: Store, task: Task, turn: Turn) {
  if (turn.model === localTools) return
  const { status } = turn
  if (status !== 'done' && status !== 'failed' && status !== 'stopped') return
  const id = runId(turn.id, turn.attempt)
  const prior = db.get('runs', id)
  if (prior?.partial && turn.usage) turn.usage.partial = true
  const record: Run = {
    id,
    taskId: task.id,
    agentId: task.agentId,
    turnId: turn.id,
    attempt: turn.attempt,
    model: turn.model,
    started: prior?.started ?? turn.created,
    finished: turn.finished,
    usage: turn.usage,
    status,
  }
  db.put('runs', record, task.id, status, turn.finished)
}

// Only terminal attempts have a final reading. Copied turns on branches,
// imported history and duplicate command deliveries never create run rows.
export function usageReport(db: Store, days: number, now = Date.now()): UsageReport {
  check(Number.isSafeInteger(days) && days >= 1 && days <= 90, 'range', '请选择最近 1 至 90 天', 400)
  const from = now - days * 86400000
  const where = "AND state!='running' AND touched BETWEEN ? AND ?"
  const rows = db.sql
    .prepare(
      `SELECT
    json_extract(body,'$.model') AS model,count(*) AS attempts,
    sum(state='failed') AS failed,sum(state='stopped') AS stopped,
    sum(json_type(body,'$.usage') IS NULL) AS missing,
    sum(json_extract(body,'$.usage.partial') IS 1) AS partial,
    count(json_extract(body,'$.usage'))-count(json_extract(body,'$.usage.cost')) AS unpriced,
    sum(json_extract(body,'$.usage.input')) AS input,
    sum(json_extract(body,'$.usage.output')) AS output,
    sum(json_extract(body,'$.usage.cacheRead')) AS reads,
    sum(json_extract(body,'$.usage.cacheWrite')) AS writes,
    sum(json_extract(body,'$.usage.reasoning')) AS reasoning,
    sum(json_extract(body,'$.usage.cost')) AS cost
    FROM items WHERE bucket='runs' ${where} GROUP BY model ORDER BY attempts DESC, model`,
    )
    .all(from, now)
  const models = rows.map((row): ModelTotals => ({
    model: String(row.model),
    attempts: Number(row.attempts),
    failed: Number(row.failed),
    stopped: Number(row.stopped),
    missing: Number(row.missing),
    partial: Number(row.partial),
    unpriced: Number(row.unpriced),
    usage:
      row.input === null
        ? undefined
        : {
            input: Number(row.input),
            output: Number(row.output),
            cacheRead: Number(row.reads) || undefined,
            cacheWrite: Number(row.writes) || undefined,
            reasoning: Number(row.reasoning) || undefined,
            cost: Number(row.cost) || undefined,
          },
  }))
  const recent = db
    .list('runs', where + ' ORDER BY touched DESC,seq DESC LIMIT 30', from, now)
    .map((r) => ({ ...r, title: db.get('tasks', r.taskId)?.title ?? '任务已移除' }))
  return { from, to: now, models, recent }
}
