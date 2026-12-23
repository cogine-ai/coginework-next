import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor, compatible } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { chatService } from './fixtures/chat-service.ts'
import { temp, until } from './helpers.ts'

test('reopening between Pi abort and work completion recovers exactly this attempt’s committed partial', async (t) => {
  const gate = Promise.withResolvers<void>()
  const service = await chatService((_, i) => ({
    text: i === 0 ? '已收到第一笔。' : i === 1 ? '复核第二笔。' : '',
    beforeHeaders: i === 2 ? gate.promise : undefined,
    hold: gate.promise,
    tail: '过时内容。',
  }))
  const db = new Store(temp(t))
  const models = createModels()
  models.setProvider(
    compatible({
      id: 'local',
      name: 'loopback',
      baseUrl: service.baseUrl,
      models: [{ id: 'test-chat', vision: false, window: 32768 }],
    }),
  )
  const work = new Work(db, catalogFor(models, 'local/test-chat'))
  let runtime = await openRuntime(work)
  t.after(async () => {
    gate.resolve()
    await runtime.close()
    db.close()
    await service.close()
  })
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const r = send({ kind: 'task.start', agentId: 'default', text: '检查进度' })
  const taskId = r.taskId!,
    turnId = r.turnId!
  const partials = ['已收到第一笔。', '复核第二笔。', '']
  for (const [i, partial] of partials.entries()) {
    if (i) send({ kind: 'run.retry', taskId, turnId, attempt: i })
    if (partial) await until(() => runtime.live.get(taskId)?.text === partial, 'visible text')
    else await until(() => service.calls.length === i + 1, 'request not yet answered')
    // Simulate loss of the host's terminal write after the Pi submission has settled.
    // Reopening must use the journal without making a replacement model request.
    const closed = Promise.withResolvers<void>()
    const discard = t.mock.method(work, 'finish', () => {
      void runtime.close().then(closed.resolve, closed.reject)
    })
    send({ kind: 'run.stop', taskId, turnId, attempt: i + 1 })
    await closed.promise
    assert.equal(discard.mock.callCount(), 1)
    discard.mock.restore()
    assert.equal(work.item(taskId).turns[0]!.status, 'stopping')
    runtime = await openRuntime(work)
    await until(() => work.item(taskId).task.status === 'stopped', 'restart completion')
    assert.equal(work.item(taskId).turns[0]!.reply, partial)
    assert.equal(service.calls.length, i + 1)
    assert.equal(service.calls[i]!.messages.filter((m) => m.role === 'user').length, 1)
  }
})
