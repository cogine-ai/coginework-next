import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { createModels } from '@earendil-works/pi-ai/models'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { attach, connectRoot, readResource } from '../src/host/files/resources.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { workbookData } from '../src/host/files/tables.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { type Analysis } from '../src/protocol/analysis.ts'
import { worksheets } from './fixtures/worksheets.ts'
import { temp, until } from './helpers.ts'

const original = readFileSync('examples/hours.csv')
const later = readFileSync('examples/hours-next.csv')
const agentId = 'default'
const spec: Analysis = {
  groupBy: ['团队'],
  metrics: [{ column: '工时', multiply: '单价', op: 'sum' }],
  filters: [
    { column: '状态', op: 'eq', value: '已确认' },
    { column: '团队', op: 'eq', value: '制作' },
  ],
}
async function ready(t: TestContext) {
  const root = temp(t)
  const db = new Store(root)
  const work = new Work(db, catalogFor(createModels()))
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const finish = async (task: string) => until(() => !work.item(task).task.active && work.item(task))
  const { taskId } = send({
    kind: 'table.analyze',
    agentId,
    spec,
    source: attach(db, '制作.csv', original).id,
  })
  const report = await finish(taskId!)
  const [file] = report.artifacts
  assert.equal(report.turns[0]?.status, 'done', report.turns[0]?.error)
  assert.deepEqual(file?.editions[0]?.analysis, spec)
  const fromTable = { artifactId: file!.id, version: 1, keep: [0] }
  const method = {
    kind: 'method.save',
    agentId,
    description: '',
    name: '成本',
    revision: 0,
    sourceTask: taskId!,
    instructions: '复核算式',
    enabled: true,
    fromTable,
  } as const
  return { send, db, finish, work, report, method, fromTable }
}

test('only an actual generated edition can authorize a method, with explicitly retained filters', async (t) => {
  const { send, db, method, fromTable, report } = await ready(t)
  const other = send({
    kind: 'agent.save',
    name: '其他',
    revision: 0,
    instructions: '',
    memory: '',
    color: 'iris',
  }).entityId!
  assert.throws(() => send({ ...method, agentId: other }), /本助手/)
  assert.throws(() => send({ ...method, shortcut: '表格' }), /统计版本/)
  assert.throws(() => send({ ...method, fromTable: { ...fromTable, version: 99 } }), /统计版本/)
  for (const keep of [[0, 0], [3]])
    assert.throws(() => send({ ...method, fromTable: { ...fromTable, keep } }), /筛选/)
  const next = send({ kind: 'task.start', agentId, text: '/提醒 本周' }).taskId!
  assert.throws(() => send({ ...method, sourceTask: next }), /统计版本/)
  const methodId = send(method).entityId!
  const saved = db.require('methods', methodId)
  assert.deepEqual(saved.recipe, { ...spec, filters: [spec.filters![0]!] })
  assert.ok(!JSON.stringify(saved).includes('制作'))
  assert.throws(
    () => send({ ...method, methodId, revision: 1, fromTable: { ...fromTable, keep: [1] } }),
    /固定/,
  )
  const v = send({
    ...method,
    methodId,
    revision: 1,
    sourceTask: undefined,
    fromTable: undefined,
    name: '每月工时成本',
  })
  assert.equal(v.revision, 2)
  const renamed = db.require('methods', methodId)
  assert.deepEqual(renamed.recipe, saved.recipe)
  assert.equal(renamed.sourceTask, method.sourceTask)
  assert.deepEqual(renamed.fromTable, saved.fromTable)
  const turn = report.turns[0]!
  db.write(() => db.turn({ ...turn, attempt: turn.attempt + 1 }))
  assert.throws(() => send(method), /最后一次/)
})

test('a calculation with no prompt needs exactly one unambiguous table, no other instructions are silently discarded', async (t) => {
  const { send, db, method, finish } = await ready(t)
  const methodId = send(method).entityId!
  const files = [attach(db, '下月.csv', later).id]
  const start = { kind: 'task.start', agentId, methodId, text: '', files } as const
  assert.throws(() => send({ ...start, files: [] }), /一份/)
  assert.throws(
    () => send({ ...start, files: [...files, attach(db, '另一份.csv', original).id] }),
    /一份/,
  )
  assert.throws(() => send({ ...start, text: '只要策划部' }), /切换到对话模型/)
  assert.throws(() => send({ ...start, required: 'word' }), /Excel/)
  const mixed = await finish(
    send({ ...start, files: [attach(db, '两页.xlsx', worksheets()).id] }).taskId!,
  )
  assert.match(mixed.turns[0]!.error!, /有多张表/)
  assert.equal(mixed.artifacts.length, 0)
  const bad = await finish(
    send({
      ...start,
      files: [attach(db, '错位.csv', Buffer.from('团队,单价,小时,状态\n会计,1,8,已确认')).id],
    }).taskId!,
  )
  assert.match(bad.turns[0]!.error!, /工时/)
  assert.equal(bad.artifacts.length, 0)
  const delayed = send(start)
  const queued = send({ kind: 'task.send', taskId: delayed.taskId!, methodId, text: '', files })
  assert.throws(
    () =>
      send({
        kind: 'queue.edit',
        revision: 0,
        taskId: delayed.taskId!,
        turnId: queued.turnId!,
        text: '改成平均',
      }),
    /切换到对话模型/,
  )
  send({ ...method, revision: 1, methodId, enabled: false })
  const result = await finish(delayed.taskId!)
  assert.equal(result.turns.length, 2)
  for (const turn of result.turns) {
    assert.equal(turn.status, 'done', turn.error)
    assert.match(turn.reply, /1390/)
    assert.equal(turn.method!.revision, 1)
    assert.ok(turn.verified?.hash)
  }
  assert.throws(() => send(start), /已停用/)
})

test('a monitored file runs the saved formula only after a change and keeps both versions readable', async (t) => {
  const { send, db, method, work, finish, report } = await ready(t)
  const methodId = send(method).entityId!
  const folder = temp(t),
    path = '工时.csv'
  writeFileSync(join(folder, path), original)
  const source = { rootId: connectRoot(db, folder).id, path, whenChanged: true }
  const save = {
    kind: 'schedule.save',
    agentId,
    methodId,
    revision: 0,
    enabled: true,
    name: '每月成本',
    text: '/统计',
    cron: '5 8 * * *',
    timezone: 'Asia/Shanghai',
  } as const
  assert.throws(() => send(save), /一份/)
  const id = send({ ...save, source }).entityId!
  const tick = () => work.tick(db.require('schedules', id).next!)
  tick()
  assert.equal(db.list('tasks').length, 1)
  writeFileSync(join(folder, path), later)
  tick()
  tick()
  const tasks = db.list('tasks')
  assert.equal(tasks.length, 2)
  const active = tasks.find((t) => t.origin === 'schedule')!
  const result = await finish(active.id)
  assert.equal(result.turns[0]?.method?.revision, 1)
  const data = workbookData(readResource(db, result.artifacts[0]!.editions[0]!.resource), '汇总')
  assert.deepEqual(
    data.rows.find((row) => row[0] === '全部记录'),
    ['全部记录', '3', '1390'],
  )
  assert.match(report.turns[0]!.reply, /1180/)
  assert.equal(db.require('schedules', id).enabled, true)
})
