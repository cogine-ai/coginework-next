import type { ActionOf, Command, Receipt } from '../../protocol/commands.ts'
import type { Actor, Store } from '../store.ts'
import { check } from '../errors.ts'
import { append } from './artifacts.ts'
import { recalculate } from './documents.ts'
import { stash } from './resources.ts'

function latest(db: Store, a: ActionOf<'workbook.adjust'>) {
  const task = db.require('tasks', a.taskId)
  check(!task.archived && !task.legacy, 'archived', '请先恢复任务或从旧记录分叉')
  const report = db.require('artifacts', a.artifactId)
  check(
    report.taskId === a.taskId && report.kind === 'workbook',
    'wrong_report',
    '请打开当前任务生成的订单报表',
  )
  check(report.version === a.version, 'changed_artifact', '报表已有新版本，请先核对最新金额。')
  return report
}

// The document worker can take seconds. Never hold a SQLite transaction while
// waiting for it. Both the live grant and exact input version must still match.
export async function adjustWorkbook(
  db: Store,
  actor: Actor,
  command: Command,
  recheck: () => void,
): Promise<Receipt> {
  const prior = db.reconcile(actor, command)
  if (prior.state === 'accepted') return prior.receipt
  check(prior.state !== 'withdrawn', 'withdrawn', '修改已撤销。')
  const a = command.action
  check(a.kind === 'workbook.adjust', 'wrong_command', '请选择订单报表')
  const original = latest(db, a).editions.at(-1)!
  const result = await recalculate(db, original.resource, a)
  recheck()
  return db.dispatch(actor, command, () => {
    const report = latest(db, a)
    const next = append(db, report, stash(db, report.name, result.file), {
      adjustment: result.adjustment,
    })
    return { taskId: a.taskId, entityId: a.artifactId, revision: next.version }
  })
}
