import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fauxProvider,
  fauxAssistantMessage as answer,
  fauxToolCall as call,
} from '@earendil-works/pi-ai/providers/faux'
import { envelope } from '../src/protocol/commands.ts'
import { createModels } from '@earendil-works/pi-ai/models'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { feishuConfig } from '../src/host/channel/feishu.ts'
import { receipt } from './fixtures/receipt.ts'
import { temp, until } from './helpers.ts'
import { readFileSync } from 'node:fs'
import { readWorkbook } from '../src/host/files/tables.ts'
import { fakeFeishu, message, quote } from './fixtures/feishu.ts'
import protobuf from 'protobufjs'
import { fakeTelegram } from './fixtures/channel.ts'

test('require an explicit Feishu sender. Groups need both an allowlist and a bot ID', () => {
  assert.equal(feishuConfig({}), undefined)
  assert.throws(() => feishuConfig({ CW_FEISHU_APP_SECRET: 'test' }), /open_id/)
  const config = {
    CW_FEISHU_APP_ID: 'cli_0000000000000001',
    CW_FEISHU_APP_SECRET: 'fixture-secret',
    CW_FEISHU_USERS: 'ou_local, ou_others',
  }
  assert.deepEqual(feishuConfig(config)?.users, ['ou_local', 'ou_others'])
  assert.throws(() => feishuConfig({ ...config, CW_FEISHU_GROUPS: 'oc_project' }), /机器人/)
})

test('official Feishu SDK handshake, duplicate messages, files, reconnect and a simultaneous Telegram bot', async (t) => {
  const fs = await fakeFeishu()
  const tg = await fakeTelegram()
  const root = temp(t)
  const config = {
    root,
    port: 0,
    catalog: catalogFor(createModels()),
    feishu: { ...fs.config, files: true },
    telegram: tg.config,
  }
  const long = protobuf.util.Long
  assert.ok(long)
  const host = await startHost(config)
  try {
    const api = new Client(host.url, host.secret)
    await fs.connected()
    assert.equal(protobuf.util.Long, long)
    await until(
      async () =>
        (await api.home()).channels?.connections?.some(
          (c) => c.channel === 'feishu' && c.state === 'connected',
        ),
      'connected',
    )
    const ask = message('om_first', '/笔记 月度复盘\n华东 2350 元')
    assert.equal(await fs.receive(ask), 200)
    ask.header.event_id = 'ev_replayed'
    assert.equal(await fs.receive(ask), 200)
    await until(() => fs.sent.length === 2, 'note and file delivered')
    const page = await api.home()
    assert.equal(page.tasks.length, 1)
    const task = page.tasks[0]!
    assert.equal(task.origin, 'feishu')
    assert.equal((await api.item(task.id)).turns.length, 1)
    assert.equal(page.channels?.routes.length, 1)
    assert.equal(page.channels?.routes[0]?.files, true)
    assert.equal(fs.sent[0]?.path, '/open-apis/im/v1/messages/om_first/reply')
    assert.match(fs.sent[0]!.body.uuid, /^[a-f0-9]{32}$/)
    assert.equal(fs.sent[1]?.body.msg_type, 'file')
    assert.equal(JSON.parse(fs.sent[1]!.body.content).file_key, 'file_1')
    assert.match(fs.files[0]!.bytes.toString(), /华东 2350 元/)
    await fs.receive(message('om_another', '/笔记 回访', false, 'ou_denied'))
    await fs.receive(message('om_robot', '/笔记 忽略', false, 'ou_robot'))
    const group = message('om_group', '/笔记 团队工作', true)
    group.event.message.mentions[0]!.id.open_id = 'ou_else'
    await fs.receive(group)
    assert.equal((await api.home()).tasks.length, 1)
    fs.drop()
    await until(() => fs.handshakes() > 1, 'SDK reconnect')
    assert.equal(await fs.receive(ask), 200)
    await fs.receive(message('om_group2', '/笔记 团队工作', true))
    await tg.receive(host.url, 1, '/笔记 来自另一渠道')
    await until(() => fs.sent.length === 4 && tg.sent.length === 1, 'isolated provider policies')
    const latest = await api.home()
    assert.equal(latest.tasks.length, 3)
    assert.equal(latest.channels?.routes.filter((r) => r.files).length, 2)
    assert.equal(latest.channels?.routes.filter((r) => !r.files).length, 1)
    assert.equal((await api.item(task.id)).turns.length, 1)
    assert.deepEqual(fs.problems, [])
  } finally {
    await host.close()
    await fs.close()
    tg.close()
  }
})

test('a question can be answered in Feishu after a restart. Unlink remains in force and replay is silent', async (t) => {
  const fs = await fakeFeishu()
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  faux.setResponses([
    answer([call('ask_user', { question: '抽查哪个批次？' }, { id: 'q1' })], { stopReason: 'toolUse' }),
    answer('已核对第二批'),
  ])
  const config = {
    root: temp(t),
    port: 0,
    catalog: catalogFor(models, 'faux/faux-1'),
    feishu: { ...fs.config, inputs: true },
  }
  let host = await startHost(config)
  try {
    const initial = message('om_one', '核对两批收入')
    assert.equal(await fs.receive(initial), 200)
    await until(() => fs.sent.length === 1)
    assert.equal(JSON.parse(fs.sent[0]!.body.content).text, '抽查哪个批次？')
    let api = new Client(host.url, host.secret)
    await until(async () => (await api.deliveries()).deliveries[0]?.state === 'sent')
    await host.close()
    host = await startHost(config)
    api = new Client(host.url, host.secret)
    await until(() => fs.handshakes() === 2)
    await fs.receive(initial)
    const choice = quote('om_two', 'om_botQuestion', '第二批')
    await fs.receive(choice)
    await fs.receive(choice)
    await until(() => fs.sent.length === 2)
    assert.equal(JSON.parse(fs.sent[1]!.body.content).text, '已核对第二批')
    assert.deepEqual(fs.reads, [])
    assert.match(fs.sent[1]!.path, /om_two\/reply$/)
    const h = await api.home(),
      route = h.channels!.routes[0]!
    assert.equal(h.tasks.length, 1)
    assert.equal((await api.item(h.tasks[0]!.id)).turns.length, 1)
    await api.dispatch(
      envelope(h, { kind: 'channel.set', routeId: route.id, revision: route.revision, enabled: false }),
    )
    await fs.receive(message('om_off', '/new 别投递'))
    assert.equal((await api.home()).tasks.length, 1)
    assert.equal(fs.sent.length, 2)
  } finally {
    await host.close()
    await fs.close()
  }
})

test('a lost Feishu reply stays unknown across restart, and a verified retry uses the original UUID and topic', async (t) => {
  const fs = await fakeFeishu((n) => (n === 1 ? 'lost' : 'sent'))
  const config = { root: temp(t), port: 0, catalog: catalogFor(createModels()), feishu: fs.config }
  let host = await startHost(config)
  try {
    const req = message('om_schedule', '/提醒 交接', true)
    Object.assign(req.event.message, { thread_id: 'omt_project' })
    await fs.receive(req)
    let api = new Client(host.url, host.secret)
    await until(
      async () => (await api.deliveries()).deliveries[0]?.state === 'unknown',
      'verify lost receipt',
    )
    await host.close()
    host = await startHost(config)
    await until(() => fs.handshakes() === 2)
    api = new Client(host.url, host.secret)
    const old = (await api.deliveries()).deliveries[0]!
    assert.equal(old.message, 'om_schedule')
    assert.equal(fs.sent[0]?.body.reply_in_thread, true)
    assert.equal(fs.sent.length, 1)
    await api.dispatch(
      envelope(await api.home(), {
        kind: 'delivery.review',
        deliveryId: old.id,
        revision: old.revision,
        outcome: 'not_received',
      }),
    )
    await until(async () => (await api.deliveries()).deliveries[0]?.state === 'sent')
    assert.equal(fs.sent.length, 2)
    assert.deepEqual(fs.sent[0], fs.sent[1])
    assert.equal((await api.home()).tasks.length, 1)
  } finally {
    await host.close()
    await fs.close()
  }
})

test('quote a private spreadsheet, calculate it once, reply with real Excel and retain the original across restarts', async (t) => {
  const fs = await fakeFeishu()
  const config = {
    root: temp(t),
    port: 0,
    catalog: catalogFor(createModels()),
    feishu: { ...fs.config, inputs: true, files: true },
  }
  const bytes = readFileSync('examples/materials/orders.csv')
  fs.refs.set('om_orders', { name: '十二月订单.csv', bytes })
  let host = await startHost(config)
  try {
    const ask = quote('om_report', 'om_orders', '/表格 华东')
    assert.equal(await fs.receive(ask), 200)
    await fs.receive(ask)
    await until(() => fs.sent.length === 2, 'actual Excel reply')
    assert.deepEqual(fs.reads, ['om_orders'])
    assert.deepEqual(fs.downloads, ['om_orders'])
    assert.deepEqual(fs.problems, [])
    const plain = JSON.parse(fs.sent[0]!.body.content).text
    assert.match(plain, /软件 · 1,500\.00/)
    assert.match(plain, /服务 · 850\.00 · 1,150\.00 · 300\.00 · 2/)
    assert.match(plain, /合计 · 2,350\.00 · 2,950\.00 · 600\.00 · 4/)
    assert.doesNotMatch(plain, /\*\*|\|---/)
    assert.equal(readWorkbook(fs.files[0]!.bytes)[8]?.[5], '2350')
    let api = new Client(host.url, host.secret)
    const task = (await api.home()).tasks[0]!
    await until(async () => (await api.deliveries()).deliveries.every((row) => row.state === 'sent'))
    await host.close()
    fs.refs.delete('om_orders')
    host = await startHost(config)
    api = new Client(host.url, host.secret)
    await fs.receive(ask)
    const view = await api.item(task.id)
    assert.equal(view.turns.length, 1)
    const ref = view.resources.find((r) => r.name === '十二月订单.csv')!
    assert.deepEqual(view.turns[0]!.files, [ref.id])
    assert.deepEqual(Buffer.from(await api.download(ref.id)), bytes)
    assert.deepEqual(fs.reads, ['om_orders'])
    assert.equal(fs.sent.length, 2)
  } finally {
    await host.close()
    await fs.close()
  }
})

test('never pass missing or foreign material to a model and keep outputs opt-in independently', async (t) => {
  const fs = await fakeFeishu()
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  faux.setResponses([answer('仅应出现在没有文件的普通回复中')])
  const config = {
    root: temp(t),
    port: 0,
    catalog: catalogFor(models, 'faux/faux-1'),
    feishu: { ...fs.config, inputs: true },
  }
  const file = { name: '订阅.csv', bytes: readFileSync('examples/materials/orders.csv') }
  fs.refs.set('om_unrelated', { ...file, user: 'ou_else' })
  fs.refs.set('om_elsewhere', { ...file, chat: 'oc_else' })
  fs.refs.set('om_data', file)
  fs.refs.set('om_plain', { ...file, kind: 'text' })
  const host = await startHost(config)
  try {
    for (const id of ['om_unrelated', 'om_missing', 'om_elsewhere']) {
      const n = fs.sent.length
      await fs.receive(quote(id + '_query', id, '/new 请提取金额'))
      await until(() => fs.sent.length > n, 'reject ' + id)
      const reply = JSON.parse(fs.sent[n]!.body.content).text
      assert.match(reply, /无法读取引用资料/)
      assert.doesNotMatch(reply, /private response/)
    }
    await fs.receive(quote('om_text', 'om_plain', '/new 继续说'))
    await until(() => fs.sent.length === 4)
    assert.match(fs.sent[3]!.body.content, /普通回复/)
    await fs.receive(quote('om_work', 'om_data', '/new /表格 华东'))
    await until(() => fs.sent.length === 5)
    assert.match(fs.sent[4]!.body.content, /2,?350/)
    await fs.receive(quote('om_in_group', 'om_data', '/new /笔记 群聊', true))
    await until(() => fs.sent.length === 6)
    assert.deepEqual(fs.downloads, ['om_data'])
    assert.equal(fs.reads.length, 5)
    assert.equal(fs.files.length, 0)
    assert.deepEqual(fs.problems, [])
  } finally {
    await host.close()
    await fs.close()
  }
})

test('an acknowledged slow reference can be stopped and never attaches late', async (t) => {
  const fs = await fakeFeishu()
  const gate = Promise.withResolvers<void>()
  const config = {
    root: temp(t),
    port: 0,
    catalog: catalogFor(createModels()),
    feishu: { ...fs.config, inputs: true },
  }
  fs.refs.set('om_slow', {
    name: 'slow.csv',
    bytes: readFileSync('examples/materials/orders.csv'),
    wait: gate.promise,
  })
  const host = await startHost(config)
  try {
    const api = new Client(host.url, host.secret)
    assert.equal(await fs.receive(quote('om_calc', 'om_slow', '/表格 华东')), 200)
    await until(() => fs.downloads.length === 1)
    const page = await api.home(),
      task = page.tasks[0]!
    await api.dispatch(envelope(page, { kind: 'run.stop', taskId: task.id, turnId: task.active! }))
    await until(() => fs.sent.length === 1)
    assert.match(fs.sent[0]!.body.content, /已停止/)
    gate.resolve()
    await fs.receive(message('om_again', '/笔记 流程仍可用'))
    await until(() => fs.sent.length === 2)
    const view = await api.item(task.id)
    assert.equal(view.turns.find((r) => r.id === task.active)?.status, 'stopped')
    assert.equal(view.resources.filter((r) => r.name === 'slow.csv').length, 0)
  } finally {
    gate.resolve()
    await host.close()
    await fs.close()
  }
})

test('restart while fetching a referenced image reopens the job, OCRs the actual raster and sends only text', async (t) => {
  const fs = await fakeFeishu()
  const gate = Promise.withResolvers<void>()
  const config = {
    root: temp(t),
    port: 0,
    catalog: catalogFor(createModels()),
    feishu: { ...fs.config, inputs: true },
  }
  const file = { name: '', bytes: receipt(), kind: 'image' as const }
  fs.refs.set('om_pic', { ...file, wait: gate.promise })
  let host = await startHost(config)
  try {
    const event = quote('om_ocr', 'om_pic', '/阅读')
    assert.equal(await fs.receive(event), 200)
    await until(() => fs.downloads.length === 1)
    await host.close()
    gate.resolve()
    fs.refs.set('om_pic', file)
    host = await startHost(config)
    await fs.receive(event)
    await until(() => fs.sent.length === 1, 'OCR output')
    assert.match(fs.sent[0]!.body.content, /3718/)
    assert.deepEqual(fs.downloads, ['om_pic', 'om_pic'])
    assert.deepEqual(fs.problems, [])
    assert.equal(fs.files.length, 0)
    const api = new Client(host.url, host.secret)
    const snapshot = await api.home()
    assert.equal(snapshot.tasks.length, 1)
    const view = await api.item(snapshot.tasks[0]!.id)
    assert.equal(view.turns.length, 1)
    assert.equal(view.resources.find((r) => r.name === '引用图片.png')?.size, file.bytes.length)
  } finally {
    gate.resolve()
    await host.close()
    await fs.close()
  }
})
