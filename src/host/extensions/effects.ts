import { clearBlock, prerequisite, type Operation } from './operations.ts'
import { check, WorkError } from '../errors.ts'
import { digest, stable, type Effect, type Store } from '../store.ts'
import type { Work, Job } from '../work.ts'
import { acceptedTurn } from '../files/actions.ts'
import { actionReceipt } from '../../protocol/outcome.ts'
import type { Turn } from '../../protocol/views.ts'

// Only a later confirmed write with the same checked postconditions can
// supersede a refusal. The tool name alone may cover unrelated operations.
export function receiptsFor(db: Store, turn: Turn) {
  const confirmed = new Map<string, string>()
  return db
    .list(
      'effects',
      "AND parent=? AND json_extract(body,'$.taskId')=? ORDER BY seq DESC",
      turn.id,
      turn.taskId,
    )
    .map((record) => {
      const receipt = actionReceipt(record)
      if (record.expected) {
        const key = stable([record.name, record.revision, record.expected])
        if (record.state === 'confirmed') confirmed.set(key, record.id)
        if (record.state === 'rejected') receipt.replacedBy = confirmed.get(key)
      }
      return receipt
    })
    .reverse()
}

// A retry can legitimately use a new revision, nonce, or timestamp. Those
// changes are not evidence that the previous write failed. Keep other tools,
// reads and independent tasks available while this operation is unresolved.
export function checkPending(work: Work, job: Job, name: string, op: Operation = {}) {
  const pending = work.db
    .list(
      'effects',
      "AND state IN ('issued','unknown','queued') AND json_extract(body,'$.name')=? AND (json_extract(body,'$.taskId')=? OR json_extract(body,'$.scope')=?)",
      name,
      job.taskId,
      op.scope ?? null,
    )
    .find(
      (row) =>
        !op.scope ||
        !row.scope ||
        row.group !== op.group ||
        op.scope === row.scope ||
        (row.inferred && row.state !== 'queued'),
    )
  check(!pending, 'effect_unknown', '同一操作仍待核对。请先查询实际状态并在工作台核对，勿重新提交。')
}

/** No automatic repeat when a transport might have delivered an external mutation. */
export function reconcileInterrupted(work: Work) {
  const { db } = work
  // Restored and older workspaces can already have an unknown effect but
  // still report a completed task. Reconcile those before the next message.
  const rows = db.list('effects', "AND state IN ('issued','unknown') ORDER BY seq").filter((record) => {
    if (record.state === 'issued') return true
    if (!record.taskId) return false
    if (db.get('tasks', record.taskId)?.status === 'done') return true
    const turn = db.get('turns', record.turnId)
    return (
      turn && turn.finished && !turn.actions?.some((a) => a.id === record.id && a.state === 'unknown')
    )
  })
  if (rows.length)
    db.write(() => {
      for (const record of rows) {
        if (record.state === 'issued') {
          record.state = 'unknown'
          record.updated = Date.now()
          db.put('effects', record, record.turnId, record.state)
        }
        if (!record.taskId) continue
        const task = db.get('tasks', record.taskId)
        if (task?.status === 'done' && !task.active) {
          task.status = 'unconfirmed'
          db.task(task)
        }
        const turn = db.get('turns', record.turnId)
        if (turn?.finished && turn.taskId === record.taskId) {
          turn.actions = receiptsFor(db, turn)
          db.turn(turn)
        }
      }
    })
}
export async function externalEffect(
  work: Work,
  job: Job,
  name: string,
  parameters: unknown,
  dispatch: () => Promise<string | { queued: string; id?: unknown }>,
  guard?: Pick<Effect, 'expected' | 'checkedSources' | 'programSignature'> &
    Operation & {
      readbackOf?: (result: string) => Effect['readback']
    },
) {
  const { db } = work
  const expected = guard?.expected
  const args = stable(parameters)
  const signature = digest(stable([job.taskId, name, args]))
  const id = digest(stable([signature, job.turnId]))
  const issue = db.write(
    () => {
      const turn = acceptedTurn(work, job)
      const prev = db.get('effects', id)
      if (prev?.state === 'confirmed') return { prior: prev.result ?? '已确认' }
      if (prev?.state === 'rejected')
        throw new WorkError('effect_rejected', prev.result ?? '服务已拒绝该请求，未执行。')
      checkPending(work, job, name, guard)
      prerequisite(db, job.taskId, guard ?? {})
      if (turn.blocked) {
        clearBlock(turn, name, guard ?? {})
        db.turn(turn)
      }
      check(
        !prev || prev.state !== 'denied',
        'effect_declined',
        '上次操作已核对为未发生，请重新发起新工作',
      )
      const record: Effect = {
        id,
        attempt: job.attempt,
        revision: turn.revision,
        taskId: job.taskId,
        turnId: job.turnId,
        signature,
        name,
        args: digest(args),
        state: 'issued',
        checkedSources: guard?.checkedSources,
        scope: guard?.scope,
        group: guard?.group,
        target: guard?.target,
        inferred: guard?.inferred,
        lookupSource: guard?.lookupSource,
        programSignature: guard?.programSignature,
        expected,
        readback: expected
          ? { status: 'pending', labels: expected.fields.map((f) => f.label) }
          : undefined,
        created: Date.now(),
      }
      db.put('effects', record, job.turnId, record.state)
      return { record }
    },
    () => job.taskId,
  )
  if (!issue.record) return issue.prior
  const { record } = issue
  try {
    const reply = await dispatch()
    const result = typeof reply === 'string' ? reply : reply.queued
    if (
      record.inferred &&
      typeof reply !== 'string' &&
      reply.id !== (parameters as { id?: unknown }).id
    ) {
      delete record.scope
      delete record.target
    }
    if (typeof reply === 'string' && guard?.readbackOf) record.readback = guard.readbackOf(result)
    const state =
      typeof reply !== 'string'
        ? 'queued'
        : expected || (record.readback && record.readback.status !== 'matched')
          ? 'unknown'
          : 'confirmed'
    db.write(
      () =>
        db.put(
          'effects',
          { ...record, state, result, received: true, updated: Date.now() },
          job.turnId,
          state,
        ),
      () => job.taskId,
    )
    if (state === 'queued')
      return (
        '服务已收件排队，尚未完成。不要重投或反复查询。请继续其他独立对象，说明哪些仍在排队。' +
        (expected ? '可用原参数调用 ' + expected.tool + ' 核对。' : '') +
        '\n' +
        result
      )
    return expected
      ? '服务已返回回执。请用相同参数重新调用 ' +
          expected.tool +
          ' 核对实际状态，勿重复写入。\n' +
          result
      : result
  } catch (error) {
    const reconnect = error instanceof WorkError && error.code === 'reconnect_required'
    const rejected = error instanceof WorkError && error.code === 'effect_rejected'
    const state = rejected ? 'rejected' : 'unknown'
    db.write(
      () =>
        db.put(
          'effects',
          {
            ...record,
            state,
            received: rejected,
            reconnect: reconnect || undefined,
            readback: rejected ? undefined : record.readback,
            result: rejected ? error.message : undefined,
            updated: Date.now(),
          },
          job.turnId,
          state,
        ),
      () => job.taskId,
    )
    if (rejected || reconnect || (error instanceof WorkError && error.code === 'delivery_unknown'))
      throw error
    throw new WorkError(
      'delivery_unknown',
      '没有收到可核实的回执。请核对目标系统后再继续，不要重试此操作。',
    )
  }
}
