import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor, compatible } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { chatService } from './fixtures/chat-service.ts'
import { temp, until } from './helpers.ts'

async function setup(t: TestContext) {
  const faults = t.mock.method(console, 'error', (message: string, error: unknown) => {
    if (!(error instanceof Error && error.message.includes('simulated storage outage')))
      throw new Error(message, { cause: error })
  })
  const service = await chatService((_, i) => ({ text: '第 ' + (i + 1) + ' 次答复' }))
  const db = new Store(temp(t))
  const models = createModels()
  models.setProvider(
    compatible({
      id: 'local',
      name: 'test',
      baseUrl: service.baseUrl,
      models: [{ id: 'test-chat', vision: false, window: 32768 }],
    }),
  )
  const work = new Work(db, catalogFor(models, 'local/test-chat'))
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
    await service.close()
  })
  const send = (action: Action) => work.dispatch(localOwner, envelope(db.identity, action))
  // Fail inside SQLite, after the runtime has a result. Each transaction must
  // roll back its usage, queue activation, history index and terminal status.
  db.sql.exec(`CREATE TEMP TRIGGER no_commit BEFORE UPDATE ON items
    WHEN NEW.bucket='turns' AND NEW.state='done'
    BEGIN SELECT RAISE(ABORT,'simulated storage outage'); END;`)
  const restore = () => db.sql.exec('DROP TRIGGER no_commit')
  return { db, send, work, runtime, service, restore, faults }
}
test('a failed terminal transaction retries only the commit and starts the next queued turn once', async (t) => {
  const { db, work, send, runtime, service, restore, faults } = await setup(t)
  const { taskId } = send({ kind: 'task.start', agentId: 'default', text: '问题一' })
  assert.ok(taskId)
  send({ kind: 'task.send', taskId, text: '问题二', whenBusy: 'queue' })
  const view = () => work.item(taskId)
  await until(() => runtime.live.get(taskId)?.saving || view().task.status === 'failed', 'pending save')
  assert.equal(view().task.status, 'running')
  assert.equal(runtime.live.get(taskId)?.text, '第 1 次答复')
  assert.equal(service.calls.length, 1)
  assert.equal(view().turns[1]?.status, 'queued')
  restore()
  await until(() => view().task.status === 'done')
  assert.deepEqual(
    view().turns.map((t) => [t.attempt, t.status, t.reply]),
    [
      [1, 'done', '第 1 次答复'],
      [1, 'done', '第 2 次答复'],
    ],
  )
  assert.equal(service.calls.length, 2)
  assert.equal(faults.mock.callCount(), 1)
  for (const turn of view().turns) {
    const events = db.list('stages', 'AND parent=?', turn.id)
    for (const kind of ['joined', 'text', 'end'])
      assert.equal(events.filter((row) => row.kind === kind).length, 1, kind)
  }
})

test('shutting down during a failed write leaves a settled Pi answer recoverable with no new provider request', async (t) => {
  const { db, work, send, runtime, service, restore } = await setup(t)
  const { taskId } = send({ kind: 'task.start', agentId: 'default', text: '请核对库存' })
  assert.ok(taskId)
  await until(() => runtime.live.get(taskId)?.saving)
  await runtime.close()
  assert.equal(work.item(taskId).task.status, 'running')
  restore()
  db.close()
  const reopened = new Store(db.root)
  const recovered = new Work(reopened, work.catalog)
  const next = await openRuntime(recovered)
  try {
    await until(() => recovered.item(taskId).task.status === 'done')
    assert.equal(recovered.item(taskId).turns[0]?.reply, '第 1 次答复')
    assert.equal(service.calls.length, 1)
  } finally {
    await next.close()
    reopened.close()
  }
})
test('storage recovery keeps a single local edit, respects user stop, and releases active slots without retry spin', async (t) => {
  const { work, send, runtime, restore, service, faults } = await setup(t)
  const finish = t.mock.method(work, 'finish')
  const { taskId, turnId } = send({
    kind: 'task.start',
    agentId: 'default',
    text: '/笔记 交付\n只保留这份笔记',
  })
  assert.ok(taskId && turnId)
  await until(() => runtime.live.get(taskId)?.saving)
  assert.equal(work.item(taskId).artifacts.length, 1)
  send({ kind: 'run.stop', taskId, turnId })
  restore()
  await until(() => work.item(taskId).task.status === 'stopped')
  assert.equal(work.item(taskId).artifacts[0]?.editions.length, 1)
  assert.equal(service.calls.length, 0)
  assert.equal(faults.mock.callCount(), 1)
  assert.equal(finish.mock.callCount(), 2)
  assert.equal(runtime.live.has(taskId), false)
})
