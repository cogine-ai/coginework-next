import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createModels } from '@earendil-works/pi-ai/models'
import { catalogFor } from '../src/host/runtime/models.ts'
import { Client } from '../src/protocol/client.ts'
import { startHost } from '../src/host/server.ts'
import { temp, until } from './helpers.ts'

test('Telegram webhook redelivery and a lost outgoing response do not duplicate work or delivery', async (t) => {
  const sent: unknown[] = []
  const receiver = createServer(async (req, res) => {
    let message = ''
    for await (const part of req) message += part
    sent.push(JSON.parse(message))
    if (sent.length === 1) {
      res.destroy()
      return
    }
    res.end(JSON.stringify({ ok: true, result: { message_id: 15 } }))
  })
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  const info = receiver.address()
  assert.ok(info && typeof info !== 'string')
  const root = temp(t)
  const config = {
    root,
    port: 0,
    catalog: catalogFor(createModels()),
    telegram: {
      endpoint: 'http://127.0.0.1:' + info.port,
      token: '000:test',
      secret: 'only-test-fixture',
      users: ['42'],
    },
  }
  let host = await startHost(config)
  try {
    const receive = (id: number, user = 42, secret = config.telegram.secret) =>
      fetch(host.url + '/api/channel/telegram', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
        body: JSON.stringify({
          update_id: id,
          message: {
            message_id: id,
            chat: { id: 33 },
            message_thread_id: 7,
            from: { id: user },
            text: '/笔记 第' + id + '份\n草稿',
          },
        }),
      })
    assert.equal((await receive(1, 42, 'other')).status, 401)
    assert.equal((await receive(1, 777)).status, 403)
    assert.deepEqual(
      (await Promise.all([receive(1), receive(1)])).map((r) => r.status),
      [200, 200],
    )
    await until(() => sent.length === 1)
    await host.close()
    host = await startHost(config)
    assert.equal((await receive(1)).status, 200)
    assert.equal((await receive(2)).status, 200)
    await until(() => sent.length === 2)
    const client = new Client(host.url, host.secret)
    const { tasks } = await client.home()
    assert.equal(tasks.length, 1)
    const item = await client.item(tasks[0]!.id)
    assert.equal(item.task.origin, 'telegram')
    assert.equal(item.turns.length, 2)
    assert.equal(item.artifacts.length, 2)
    assert.deepEqual(
      sent.map((x) => (x as { message_thread_id: number }).message_thread_id),
      [7, 7],
    )
  } finally {
    await host.close()
    receiver.closeAllConnections()
    receiver.close()
  }
})
import { fakeTelegram } from './fixtures/channel.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import {
  fauxProvider,
  fauxAssistantMessage as answer,
  fauxToolCall as call,
} from '@earendil-works/pi-ai/providers/faux'
test('a file can be redelivered independently at the exact edition, unlink pauses its schedule and rejoining starts fresh', async (t) => {
  const tg = await fakeTelegram((n) => (n === 1 ? 'lost' : n === 2 ? 'rejected' : 'sent'))
  t.after(tg.close)
  const host = await startHost({
    root: temp(t),
    port: 0,
    modelEnv: { CW_OFFLINE: '1' },
    telegram: { ...tg.config, files: true },
  })
  t.after(() => host.close())
  const api = new Client(host.url, host.secret)
  const home = await api.home()
  const send = (action: Action) => api.dispatch(envelope(home, action))
  await tg.receive(host.url, 11, '/笔记 验收\n最初正文')
  const [file, reply] = await until(async () => {
    const { deliveries: rows } = await api.deliveries(undefined, true)
    return rows.length === 2 && rows
  })
  assert.equal(reply!.state, 'unknown')
  assert.equal(file!.state, 'declined')
  assert.equal(file!.kind, 'file')
  const item = await api.item(file!.taskId)
  assert.equal(item.artifacts.length, 1)
  const artifact = item.artifacts[0]!
  await send({
    kind: 'artifact.edit',
    taskId: item.task.id,
    artifactId: artifact.id,
    version: 1,
    text: '这是新版，不能随旧收据补发',
  })
  const retry = envelope(home, {
    kind: 'delivery.review',
    deliveryId: file!.id,
    revision: file!.revision,
    outcome: 'not_received',
  })
  const receipts = await Promise.all(Array.from({ length: 12 }, () => api.dispatch(retry)))
  assert.ok(receipts.every((r) => r.revision === receipts[0]!.revision))
  await until(async () => (await api.deliveries()).deliveries[0]?.remoteId === 103)
  assert.equal(tg.sent.length, 3)
  assert.deepEqual(tg.sent[2], tg.sent[1])
  assert.match(tg.sent[2]!.document!, /最初正文/)
  const report = await api.diagnostics(file!.taskId, file!.turnId)
  assert.ok(
    report.events.some(
      (e) =>
        e.kind === 'delivery' &&
        e.item === 'file' &&
        e.sends === 2 &&
        e.version === 1 &&
        e.attempt === 1,
    ),
  )
  assert.ok(
    report.events.some((e) => e.kind === 'delivery' && e.item === 'answer' && e.state === 'unknown'),
  )
  assert.doesNotMatch(JSON.stringify(report), /最初正文|验收|receipt-|新版/)
  assert.equal(tg.sent[2]!.message_thread_id, 8)
  assert.equal(tg.sent[2]!.reply_parameters?.message_id, 11)
  assert.equal(tg.sent[2]!.chat_id, '33')
  assert.equal((await api.item(item.task.id)).turns.length, 1)
  await send({
    kind: 'delivery.review',
    deliveryId: reply!.id,
    revision: reply!.revision,
    outcome: 'confirmed',
  })
  assert.equal((await api.deliveries(undefined, true)).deliveries.length, 0)
  const route = (await api.home()).channels!.routes[0]!
  const plan = await send({
    kind: 'schedule.save',
    agentId: 'default',
    name: '渠道计划',
    text: '/提醒 交付',
    cron: '0 9 * * *',
    revision: 0,
    enabled: true,
    timezone: 'UTC',
    routeId: route.id,
  })
  await send({ kind: 'schedule.run', scheduleId: plan.entityId! })
  await until(() => tg.sent.length === 4)
  assert.match(tg.sent[3]!.text!, /交付/)
  assert.equal(tg.sent[3]!.message_thread_id, 8)
  assert.equal(tg.sent[3]!.reply_parameters, undefined)
  const stopped = await send({
    kind: 'channel.set',
    routeId: route.id,
    revision: route.revision,
    enabled: false,
  })
  assert.equal((await api.home()).schedules[0]!.enabled, false)
  await assert.rejects(send({ kind: 'schedule.run', scheduleId: plan.entityId! }), /断开/)
  await tg.receive(host.url, 12, '/提醒 禁止发送')
  assert.equal((await api.home()).tasks.length, 2)
  await send({ kind: 'channel.set', routeId: route.id, revision: stopped.revision!, enabled: true })
  await tg.receive(host.url, 13, '/提醒 新任务')
  await until(() => tg.sent.length === 5)
  assert.equal((await api.home()).tasks.length, 3)
  assert.equal((await api.home()).schedules[0]!.enabled, false)
})
test('answering a channel question from the desk sends a separate final reply, including after restart', async (t) => {
  const tg = await fakeTelegram()
  t.after(tg.close)
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  faux.setResponses([
    answer([call('ask_user', { question: '哪一份？' }, { id: 'q1' })], { stopReason: 'toolUse' }),
    answer('完成核查'),
  ])
  const config = {
    root: temp(t),
    port: 0,
    catalog: catalogFor(models, 'faux/faux-1'),
    telegram: tg.config,
  }
  let host = await startHost(config)
  t.after(() => host.close())
  await tg.receive(host.url, 1, '帮我核查')
  let api = new Client(host.url, host.secret)
  await until(async () => (await api.deliveries()).deliveries[0]?.state === 'sent')
  assert.equal(tg.sent[0]!.text, '哪一份？')
  await host.close()
  host = await startHost(config)
  api = new Client(host.url, host.secret)
  const h = await api.home()
  const taskId = h.tasks[0]!.id
  const turn = (await api.item(taskId)).turns[0]!
  const q = turn.requests[0]!
  await api.dispatch(
    envelope(h, {
      kind: 'request.respond',
      taskId,
      turnId: turn.id,
      answer: '第一份',
      requestId: q.id,
      revision: q.revision,
    }),
  )
  await until(() => tg.sent.length === 2)
  assert.equal(tg.sent[1]!.text, '完成核查')
  assert.deepEqual(
    (await api.deliveries()).deliveries.map((d) => d.kind),
    ['answer', 'question'],
  )
})
