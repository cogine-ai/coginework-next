import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { Work } from '../src/host/work.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { temp, until } from './helpers.ts'

const base = {
  kind: 'schedule.save',
  agentId: 'default',
  revision: 0,
  enabled: true,
  name: '复核',
  text: '/提醒 提交报告',
  timezone: 'Asia/Shanghai',
} as const
test('a missed one-time schedule retires in the admission commit and manual execution consumes it too', (t) => {
  const root = temp(t)
  let store = new Store(root)
  t.after(() => store.close())
  const open = () => new Work(store, catalogFor(createModels()))
  let work = open()
  const action = { ...base, runAt: Date.now() + 60000 }
  const cmd = envelope(store.identity, action)
  const id = work.dispatch(localOwner, cmd).entityId!
  const time = action.runAt + 10000
  assert.equal(work.tick(time - 10001), 0)
  store.close()
  store = new Store(root)
  work = open()
  assert.equal(work.tick(time), 1)
  const saved = store.require('schedules', id)
  assert.equal(saved.next, null)
  assert.equal(saved.completed, true)
  assert.equal(saved.enabled, false)
  assert.equal(work.dispatch(localOwner, cmd).entityId, id)
  assert.equal(work.tick(time + 1), 0)
  assert.equal(store.list('tasks').length, 1)
  const second = work.dispatch(localOwner, envelope(store.identity, action)).entityId!
  work.dispatch(localOwner, envelope(store.identity, { kind: 'schedule.run', scheduleId: second }))
  assert.equal(work.tick(time + 2), 0)
  assert.equal(store.list('tasks').length, 2)
  for (const a of [
    { ...action, cron: '0 9 * * *' },
    { ...action, runAt: Date.now() - 30 },
    { ...base },
  ])
    assert.throws(() => work.dispatch(localOwner, envelope(store.identity, a)), /时间|周期/)
})
test('a monitor hashes actual bytes, pins exactly the new input, skips unchanged periods and pauses on disappearance', async (t) => {
  const root = temp(t),
    folder = temp(t),
    path = 'orders.csv',
    file = join(folder, path)
  const db = new Store(root)
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const runtime = await openRuntime(work)
  t.after(() => runtime.close())
  const data = readFileSync('examples/materials/orders.csv', 'utf8')
  writeFileSync(file, data)
  const source = { rootId: connectRoot(db, folder).id, path, whenChanged: true }
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const save = { ...base, source, cron: '0 9 * * *', text: '/表格 华东' }
  const id = send(save).entityId!
  const entry = () => db.require('schedules', id)
  const tick = () => work.tick(entry().next!)
  tick()
  utimesSync(file, new Date(), new Date(2000))
  tick()
  assert.equal(db.list('tasks').length, 0)
  assert.ok(entry().checkedAt)
  const next = data.replace('850,0', '850,5')
  writeFileSync(file, next)
  tick()
  const taskId = entry().last!.taskId!
  writeFileSync(file, data)
  const done = await until(() => work.item(taskId).task.status === 'done' && work.item(taskId))
  assert.match(done.turns[0]!.reply, /2,345\.00/)
  assert.equal(readResource(db, db.require('resources', done.turns[0]!.files[0]!)).toString(), next)
  assert.deepEqual(done.task.roots, [])
  tick()
  tick()
  assert.equal(db.list('tasks').length, 2)
  await until(() => work.item(entry().last!.taskId!).task.status === 'done')
  rmSync(file)
  tick()
  assert.match(entry().last!.error!, /移动/)
  assert.equal(entry().enabled, false)
  assert.equal(db.list('tasks').length, 2)
  assert.throws(() => send({ ...save, scheduleId: id, revision: 1 }), /已修改/)
})
