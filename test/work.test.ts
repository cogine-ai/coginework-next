import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { temp } from './helpers.ts'

test('only a deliberate follow-up crosses the turn boundary; stop holds the queue', (t) => {
  const store = new Store(temp(t))
  t.after(() => store.close())
  const work = new Work(store, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(store.identity, a))
  const first = send({ kind: 'task.start', agentId: 'default', text: 'A' })
  const taskId = first.taskId!,
    turnId = first.turnId!
  assert.equal(work.item(taskId).task.active, turnId)
  const second = send({ kind: 'task.send', taskId, text: 'B', whenBusy: 'queue' })
  assert.throws(() => send({ kind: 'task.send', taskId, text: 'C', whenBusy: 'reject' }), /执行/)
  send({ kind: 'run.stop', taskId, turnId })
  work.finish(turnId, { status: 'stopped', reply: '' })
  assert.equal(work.item(taskId).task.paused, true)
  assert.deepEqual(
    work.item(taskId).turns.map((s) => s.status),
    ['stopped', 'queued'],
  )
  send({ kind: 'queue.edit', taskId, turnId: second.turnId!, revision: 0, text: 'B edited' })
  send({ kind: 'queue.send', taskId, turnId: second.turnId! })
  assert.throws(() => send({ kind: 'run.stop', taskId, turnId }), /当前/)
  assert.equal(work.item(taskId).task.active, second.turnId)
  work.finish(second.turnId!, { status: 'done', reply: 'B result' })
  const fork = send({ kind: 'task.branch', taskId, mode: 'fork' })
  assert.deepEqual(
    work.item(fork.taskId!).turns.map((s) => s.text),
    ['B edited'],
  )
  send({ kind: 'task.update', taskId, archived: true })
  assert.equal(work.item(fork.taskId!).task.archived, false)
})
test('a scoped method stays pinned on submit and cannot be requested by another agent', (t) => {
  const store = new Store(temp(t))
  t.after(() => store.close())
  const work = new Work(store, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(store.identity, a))
  const base = {
    kind: 'method.save',
    agentId: 'default',
    description: '合计',
    instructions: '每周合计',
    enabled: true,
    name: '日报',
    revision: 0,
  } as const
  const methodId = send(base).entityId!
  const { turnId } = send({ kind: 'task.start', agentId: 'default', text: 'A', methodId })
  send({ ...base, methodId, revision: 1, instructions: '每月合计' })
  assert.equal(store.require('plans', turnId!).method?.instructions, base.instructions)
  const agentId = send({
    kind: 'agent.save',
    name: 'B',
    memory: '',
    instructions: '',
    color: 'pine',
    revision: 0,
  }).entityId!
  assert.throws(() => send({ kind: 'task.start', agentId, text: 'B', methodId }), /方法/)
})

test('one due period creates one task and persists the next time, even after long downtime', (t) => {
  const store = new Store(temp(t))
  t.after(() => store.close())
  const work = new Work(store, catalogFor(createModels()))
  const cron = {
    kind: 'schedule.save',
    revision: 0,
    name: '每日整理',
    agentId: 'default',
    text: '当日汇总',
    cron: '5 9 * * 1-5',
    timezone: 'Asia/Shanghai',
    enabled: true,
  } as const
  const id = work.dispatch(localOwner, envelope(store.identity, cron)).entityId!
  const time = store.require('schedules', id).next!
  assert.equal(work.tick(time - 1), 0)
  const missed = time + 7 * 86400000
  assert.equal(work.tick(missed), 1)
  assert.equal(work.tick(missed), 0)
  assert.equal(store.list('tasks').length, 1)
  const current = store.require('schedules', id)
  assert.ok(current.next! > missed)
  assert.equal(work.item(current.last!.taskId!).task.origin, 'schedule')
  assert.throws(() =>
    work.dispatch(localOwner, envelope(store.identity, { ...cron, timezone: 'Bad/Time' })),
  )
})

test('an edited queue entry waits before promotion, chosen order survives a branch and stale editors cannot change it', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const first = send({ kind: 'task.start', agentId: 'default', text: 'A' })
  const taskId = first.taskId!
  const second = send({ kind: 'task.send', taskId, text: 'B' })
  const third = send({ kind: 'task.send', taskId, text: 'C' })
  const target = { taskId, turnId: second.turnId! }
  send({ kind: 'queue.hold', ...target, revision: 0, held: true })
  assert.throws(() => send({ kind: 'queue.edit', ...target, revision: 0, text: 'old' }), /另一处/)
  assert.throws(() => send({ kind: 'queue.remove', ...target }), /编辑/)
  work.finish(first.turnId!, { status: 'done', reply: '1' })
  assert.equal(work.item(taskId).task.paused, true)
  send({ kind: 'queue.send', taskId, turnId: third.turnId! })
  work.finish(third.turnId!, { status: 'done', reply: '2' })
  assert.equal(work.item(taskId).task.paused, true)
  send({ kind: 'queue.edit', ...target, revision: 1, text: '修订B' })
  send({ kind: 'queue.send', ...target, revision: 2 })
  work.finish(second.turnId!, { status: 'done', reply: '3' })
  assert.deepEqual(
    work.item(taskId).turns.map((t) => t.text),
    ['A', 'C', '修订B'],
  )
  const fork = send({ kind: 'task.branch', mode: 'fork', taskId, fromTurn: third.turnId })
  assert.deepEqual(
    work.item(fork.taskId!).turns.map((t) => t.text),
    ['A', 'C'],
  )
})

test('nested side chats return with their parent except those independently archived', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const first = send({ kind: 'task.start', agentId: 'default', text: 'primary' })
  work.finish(first.turnId!, { reply: 'response', status: 'done' })
  const taskId = first.taskId!
  const aside = (id: string) => send({ kind: 'task.branch', taskId: id, mode: 'aside' }).taskId!
  const archive = (id: string, archived: boolean) => send({ kind: 'task.update', taskId: id, archived })
  const a = aside(taskId),
    b = aside(a),
    c = aside(taskId)
  archive(c, true)
  const pending = send({ kind: 'task.send', taskId: b, text: 'second' })
  assert.throws(() => archive(taskId, true), /正在执行/)
  assert.ok(!work.item(a).task.archived)
  work.finish(pending.turnId!, { status: 'done', reply: '3' })
  archive(taskId, true)
  assert.ok([a, b, c].every((id) => work.item(id).task.archived))
  archive(taskId, false)
  assert.deepEqual(
    [a, b, c].map((id) => work.item(id).task.archived),
    [false, false, true],
  )
})

test('method changes pause reviewed schedules and reject stale drafts before changing work', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const method = {
    kind: 'method.save',
    agentId: 'default',
    name: '每周',
    enabled: true,
    description: '',
    instructions: '第一版',
    revision: 0,
    shortcut: '提醒',
  } as const
  const methodId = send(method).entityId!
  const action = {
    kind: 'task.start',
    agentId: 'default',
    text: '周报',
    methodId,
    methodRevision: 1,
  } as const
  const plan = {
    kind: 'schedule.save',
    name: '准备周报',
    cron: '0 9 * * 1',
    timezone: 'Asia/Shanghai',
    enabled: true,
    agentId: 'default',
    revision: 0,
    text: '提醒',
    methodId,
  } as const
  const a = send({ ...plan, methodRevision: 1 }).entityId!,
    b = send(plan).entityId!
  const admitted = send(action)
  const reminder = send({ kind: 'schedule.run', scheduleId: a })
  send({ ...method, methodId, revision: 1, instructions: '第二版' })
  assert.throws(() => send(action), /已更新/)
  assert.throws(() => send({ ...action, methodId: undefined }), /指定方法/)
  assert.throws(() => send({ ...plan, methodRevision: 1 }), /已更新/)
  assert.throws(() => send({ kind: 'schedule.run', scheduleId: a }), /已更新/)
  assert.equal(db.list('tasks').length, 2)
  assert.equal(db.require('plans', admitted.turnId!).method?.instructions, '第一版')
  const paused = db.require('schedules', a)
  assert.equal(paused.enabled, false)
  assert.equal(paused.next, null)
  assert.equal(paused.last?.taskId, reminder.taskId)
  assert.equal(db.require('schedules', b).enabled, true)
  const followed = send({ kind: 'schedule.run', scheduleId: b })
  assert.equal(db.require('plans', followed.turnId!).method?.revision, 2)
  send({ ...plan, revision: paused.revision, scheduleId: a, methodRevision: 2 })
  assert.equal(db.require('schedules', a).enabled, true)
  send({ ...method, methodId, revision: 2, enabled: false })
  for (const job of [a, b]) assert.equal(db.require('schedules', job).enabled, false)
})
