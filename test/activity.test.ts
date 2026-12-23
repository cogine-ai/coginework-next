import test from 'node:test'
import assert from 'node:assert/strict'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { activity, activitySql, missingChanges } from '../src/host/activity.ts'
import { taskNotifications } from '../web/state/notifications.ts'
import { taskPage } from '../src/host/queries.ts'
import { temp } from './helpers.ts'

test('other assistants and pinned recent tasks cannot hide a waiting question, review or paused queue', (t) => {
  const store = new Store(temp(t))
  t.after(() => store.close())
  const models = createModels()
  models.setProvider(fauxProvider({}).provider)
  const work = new Work(store, catalogFor(models, 'faux/faux-1'))
  const send = (a: Action) => work.dispatch(localOwner, envelope(store.identity, a))
  const other = send({
    kind: 'agent.save',
    name: '助手二',
    revision: 0,
    memory: '',
    color: 'pine',
    instructions: '复核工作',
  }).entityId!
  function start(text: string, agentId = 'default') {
    const item = send({ kind: 'task.start', text, agentId })
    return { taskId: item.taskId!, turnId: item.turnId!, attempt: 1 }
  }
  const wait = start('确定表格字段')
  work.ask(wait, {
    id: 'question-1',
    kind: 'question',
    revision: 0,
    title: '哪一列是实收？',
    detail: '',
    options: ['A', 'B'],
  })
  const pause = start('暂时停下')
  const next = send({
    kind: 'task.send',
    taskId: pause.taskId,
    text: '别弄丢这份稿',
    whenBusy: 'queue',
  })
  send({ kind: 'run.stop', taskId: pause.taskId, turnId: pause.turnId })
  work.finish(pause.turnId, { status: 'stopped', reply: '' })
  const run = start('仍在运行', other)
  for (let i = 0; i < 62; i++) {
    const { taskId, turnId } = start('完成的工作' + i, other)
    work.finish(turnId, { status: 'done', reply: '已完成' })
    send({ kind: 'task.update', taskId, pinned: true })
  }
  assert.ok(!taskPage(store).tasks.some((t) => t.agentId === 'default'))
  assert.equal(taskPage(store, '', false, 60, 0, 'default').tasks.length, 2)
  assert.equal(taskPage(store, '', false, 60, 60, other).tasks.length, 3)
  const active = activity(store)
  assert.match(
    JSON.stringify(store.sql.prepare('EXPLAIN QUERY PLAN ' + activitySql).all(0)),
    /task_activity/,
  )
  const observe = taskNotifications()
  function latest() {
    const page = taskPage(store)
    return { ...page, activity: activity(store), recentChanges: missingChanges(store, page) }
  }
  assert.deepEqual(observe(latest()), [])
  assert.deepEqual(observe(latest()), [])
  assert.equal(active.total, 3)
  assert.equal(active.needsInput, 2)
  assert.deepEqual(
    active.rows.map((item) => item.kind),
    ['question', 'queue', 'running'],
  )
  assert.equal(active.rows[0]?.requestId, 'question-1')
  assert.equal(active.rows[0]?.detail, '哪一列是实收？')
  assert.equal(active.rows[2]?.taskId, run.taskId)
  send({ kind: 'queue.remove', taskId: pause.taskId, turnId: next.turnId! })
  assert.equal(activity(store).needsInput, 1)
  work.finish(wait.turnId, { status: 'done', reply: '收到' })
  assert.equal(activity(store).needsInput, 0)
  assert.deepEqual(observe(latest()), [
    { taskId: wait.taskId, title: '助手已回复', body: '确定表格字段' },
  ])
  assert.deepEqual(observe(latest()), [])
  work.finish(run.turnId, { status: 'done', reply: '收到' })
  assert.equal(activity(store).total, 0)
  const attempt = send({
    kind: 'goal.set',
    taskId: run.taskId,
    text: '交付报告',
    target: '有原件',
    limit: 1,
    automatic: true,
  })
  work.finish(attempt.turnId!, { status: 'done', reply: '请核对报告' })
  assert.equal(activity(store).rows[0]?.kind, 'review')
  assert.equal(activity(store).needsInput, 1)
  const goal = store.require('tasks', run.taskId).goal!
  send({
    kind: 'goal.close',
    taskId: run.taskId,
    goalId: goal.id,
    revision: goal.revision!,
    verdict: 'stop',
    evidence: '',
  })
  assert.equal(activity(store).total, 0)
})

test('activity pages are bounded and return to the live first page when the last item resolves', (t) => {
  const store = new Store(temp(t))
  t.after(() => store.close())
  store.write(() => {
    for (let i = 0; i < 28; i++)
      store.task({
        id: 'run' + i,
        agentId: 'default',
        title: '任务' + i,
        model: 'local',
        roots: [],
        pinned: false,
        archived: i === 0,
        paused: false,
        created: 1,
        updated: i,
        origin: 'direct',
        active: 'turn' + i,
        status: 'running',
      })
  })
  assert.equal(activity(store).total, 27)
  const p1 = activity(store)
  assert.equal(p1.rows.length, 24)
  const p2 = activity(store, p1.rows.length)
  assert.deepEqual(
    p2.rows.map((r) => r.taskId),
    ['run25', 'run26', 'run27'],
  )
  store.write(() => {
    for (const item of p2.rows)
      store.task({ ...store.require('tasks', item.taskId), active: undefined, status: 'done' })
  })
  assert.equal(activity(store, 24).offset, 0)
  assert.throws(() => activity(store, -1))
})

test('a second question in one waiting turn notifies once, including after a reconnect', () => {
  const observe = taskNotifications()
  const snapshot = (requestId: string) => ({
    tasks: [],
    activity: {
      rows: [
        {
          kind: 'question' as const,
          requestId,
          taskId: 't1',
          agentId: 'a1',
          title: '核对报告',
          updated: 10,
        },
      ],
      needsInput: 1,
      total: 1,
      offset: 0,
    },
  })
  assert.deepEqual(observe(snapshot('request1')), [])
  assert.deepEqual(observe({ tasks: [] }), [])
  assert.deepEqual(observe(snapshot('request1')), [])
  assert.deepEqual(observe(snapshot('request2')), [
    { taskId: 't1', title: '需要你回复', body: '核对报告' },
  ])
  assert.deepEqual(observe(snapshot('request2')), [])
  const done = {
    tasks: [],
    recentChanges: [
      { id: 't1', title: '核对报告', updated: 11, status: 'failed' as const, origin: 'direct' },
    ],
  }
  assert.equal(observe(done)[0]?.title, '工作未完成')
  assert.deepEqual(observe(done), [])
  const scheduled = {
    tasks: [],
    recentChanges: [
      { id: 't2', title: '例行周报', updated: 12, status: 'done' as const, origin: 'schedule' },
    ],
  }
  assert.equal(observe(scheduled)[0]?.title, '工作已完成')
  assert.deepEqual(observe(scheduled), [])
})

test('a fast run entirely between two desktop reads notifies once. Renames, stale pages and restarts do not replay it', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const dispatch = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const view = () => ({ cursor: db.cursor, tasks: db.list('tasks') })
  const before = view()
  const observe = taskNotifications()
  assert.deepEqual(observe(before), [])
  const first = dispatch({ kind: 'task.start', agentId: 'default', text: '/笔记 一' })
  work.finish(first.turnId!, { status: 'done', reply: '一' })
  const after = view()
  assert.equal(after.tasks[0]?.completionCursor, after.cursor)
  assert.equal(observe(after)[0]?.title, '助手已回复')
  assert.deepEqual(taskNotifications()(after), [])
  const taskId = first.taskId!
  dispatch({ kind: 'task.update', taskId, title: '二' })
  assert.deepEqual(observe(view()), [])
  for (const status of ['done', 'failed'] as const) {
    const next = dispatch({ kind: 'task.send', taskId, text: '/笔记 二' })
    work.finish(next.turnId!, { status, reply: '二' })
    const notifications = observe(view())
    assert.deepEqual(notifications, [
      { taskId, title: status === 'done' ? '助手已回复' : '工作未完成', body: '二' },
    ])
    assert.deepEqual(observe(after), [])
    assert.deepEqual(observe(view()), [])
  }
})
