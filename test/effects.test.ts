import test from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope } from '../src/protocol/commands.ts'
import { diagnostics } from '../src/host/diagnostics.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { externalEffect } from '../src/host/extensions/effects.ts'
import { temp } from './helpers.ts'
import { WorkError } from '../src/host/errors.ts'
import { actionNotice } from '../src/protocol/outcome.ts'

test('a different target confirmed by the same tool cannot erase an earlier refusal', async (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const start = work.dispatch(
    localOwner,
    envelope(db.identity, { kind: 'task.start', agentId: 'default', text: '发布两份文件' }),
  )
  const job = { taskId: start.taskId!, turnId: start.turnId!, attempt: 1 }
  await assert.rejects(
    externalEffect(work, job, 'publish', { file: 'first' }, async () => {
      throw new WorkError('effect_rejected', '文件已锁定')
    }),
    /已锁定/,
  )
  await externalEffect(work, job, 'publish', { file: 'second' }, async () => '已发布')
  work.finish(job.turnId, { status: 'done', reply: '已发布第二份。' })
  const item = work.item(job.taskId)
  assert.equal(item.task.status, 'not_applied')
  assert.match(actionNotice(item.turns[0]!)!, /1 次操作未执行/)
})
test('an external action that loses its acknowledgement cannot replay before reconciliation', async (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const { taskId, turnId } = work.dispatch(
    localOwner,
    envelope(db.identity, { kind: 'task.start', agentId: 'default', text: '打印' }),
  ) as { taskId: string; turnId: string }
  let printed = 0
  const attempt = () =>
    externalEffect(work, { taskId, turnId, attempt: 1 }, 'printer', { document: 'a' }, async () => {
      printed++
      throw Error('lost')
    })
  await assert.rejects(attempt, /回执/)
  await assert.rejects(attempt, /核对/)
  await assert.rejects(
    externalEffect(
      work,
      { taskId, turnId, attempt: 1 },
      'printer',
      { document: 'a', revision: 2 },
      async () => {
        printed++
        return 'printed'
      },
    ),
    /核对/,
  )
  assert.ok(
    diagnostics(db, taskId, turnId).events.some((e) => e.kind === 'effect' && e.state === 'unknown'),
  )
  const effectId = work.item(taskId).effects[0]!.id
  const decision = envelope(db.identity, {
    kind: 'effect.resolve',
    taskId,
    turnId,
    effectId,
    outcome: 'confirmed',
    evidence: 'printed 1 copy',
  })
  assert.throws(() => work.dispatch({ subject: 'device', access: 'control' }, decision))
  work.dispatch(localOwner, decision)
  assert.equal(await attempt(), 'printed 1 copy')
  assert.equal(printed, 1)
  const report = diagnostics(db, taskId, turnId)
  assert.ok(report.events.some((e) => e.kind === 'effect' && e.state === 'confirmed'))
  assert.doesNotMatch(JSON.stringify(report), /printer|printed|document|打印/)
  assert.equal(work.item(taskId).effects.length, 0)
})
