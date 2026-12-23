import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chatService, connection } from './fixtures/chat-service.ts'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import { temp, until } from './helpers.ts'

test('compatible services can share a model ID; in-flight tasks stay bound and the next turn finds its old provider after restart', async (t) => {
  const root = temp(t)
  const apiKey = 'synthetic-local-fixture'
  const release = Promise.withResolvers<void>()
  const service = await chatService(
    (data, i) =>
      i === 0
        ? { text: '第一', tail: '次', hold: release.promise }
        : { text: JSON.stringify(data.messages).includes('第一次') ? '第二次' : '历史丢失' },
    { apiKey },
  )
  const other = await chatService(() => ({ text: '另一个服务' }))
  t.after(() => Promise.all([service.close(), other.close()]).then(() => {}))
  const options = {
    root,
    port: 0,
    remote: { address: 'http://127.0.0.1:0', port: 0 },
    modelEnv: { CW_OLLAMA: '0' },
  }
  let host = await startHost(options)
  t.after(() => {
    release.resolve()
    return host.close()
  })
  let owner = new Client(host.url, host.secret)
  const baseUrl = service.baseUrl
  assert.deepEqual(await owner.probe({ baseUrl, apiKey }), ['test-chat'])
  await assert.rejects(owner.probe({ baseUrl, apiKey: 'wrong' }), /密钥/)
  const first = await owner.changeModels(connection(baseUrl, apiKey))
  const home = await owner.home()
  assert.equal(home.preferred, first.preferred)
  assert.equal(first.connections[0]?.hasKey, true)
  assert.ok(!JSON.stringify([home, first, await owner.models()]).includes(apiKey))
  const settingsFile = join(root, 'models.json')
  if (process.platform !== 'win32') assert.equal(statSync(settingsFile).mode & 0o777, 0o600)
  const id = first.connections[0]!.id
  assert.equal(home.preferred, id + '/test-chat')
  await assert.rejects(owner.changeModels(connection(other.baseUrl)), /更新/)
  const receipt = await owner.dispatch(
    envelope(home, { kind: 'task.start', agentId: 'default', text: '请开始' }),
  )
  const taskId = receipt.taskId!
  await until(() => service.calls.length === 1)
  await assert.rejects(owner.changeModels({ kind: 'remove', id, revision: 1 }), /工作/)
  const second = await owner.changeModels({ ...connection(other.baseUrl), name: '另一家', revision: 1 })
  assert.notEqual(second.preferred, first.preferred)
  const job = await owner.dispatch(
    envelope(home, { kind: 'task.start', agentId: 'default', text: '开一个新任务' }),
  )
  await until(async () => (await owner.item(job.taskId!)).task.status === 'done')
  assert.equal((await owner.item(job.taskId!)).turns[0]?.reply, '另一个服务')
  release.resolve()
  await until(async () => (await owner.item(taskId)).task.status === 'done')
  const settled = (await owner.item(taskId)).turns[0]!
  assert.equal(settled.reply, '第一次')
  assert.equal(settled.usage?.output, 7)
  const remote = new Client(host.connectUrl!, '3'.repeat(64))
  const invitation = await owner.manage({ kind: 'invite', access: 'control' })
  assert.ok('code' in invitation)
  await remote.pair({ installation: '3'.repeat(64), code: invitation.code, label: 'mobile' })
  const state = await remote.pairStatus()
  assert.ok(state.state === 'pending')
  await owner.manage({ kind: 'approve', deviceId: state.device.id, access: 'control' })
  assert.equal((await remote.home()).canConfigureModels, false)
  await assert.rejects(remote.models())
  await assert.rejects(remote.changeModels({ kind: 'remove', revision: 2, id }))
  await assert.rejects(remote.probe({ baseUrl }))
  await host.close()
  host = await startHost(options)
  owner = new Client(host.url, host.secret)
  assert.equal((await owner.home()).preferred, second.preferred)
  await owner.dispatch(envelope(home, { kind: 'task.send', taskId, text: '继续' }))
  await until(async () => (await owner.item(taskId)).task.status === 'done')
  assert.equal((await owner.item(taskId)).turns[1]?.reply, '第二次')
  assert.equal(service.calls.length, 2)
  assert.equal(other.calls.length, 1)
  const reset = await owner.changeModels({ kind: 'key', id, revision: 2, apiKey: '' })
  assert.equal(reset.connections[0]?.hasKey, false)
  assert.ok(!readFileSync(settingsFile, 'utf8').includes(apiKey))
  const preferred = await owner.changeModels({ kind: 'prefer', revision: 3, model: first.preferred })
  assert.equal(preferred.preferred, first.preferred)
  const removed = await owner.changeModels({ kind: 'remove', revision: 4, id })
  assert.equal(removed.preferred, 'workbench')
  assert.ok(!removed.list.find((m) => m.id === first.preferred))
})

test('a malformed settings file or offline mode never hides the local workbench or rewrites the file', async (t) => {
  const root = temp(t)
  const file = join(root, 'models.json')
  writeFileSync(file, '{"bad":true}')
  for (const modelEnv of [{ CW_OLLAMA: '0' }, { CW_OFFLINE: '1' }]) {
    const host = await startHost({ root, port: 0, modelEnv })
    try {
      const owner = new Client(host.url, host.secret)
      assert.equal((await owner.home()).preferred, 'workbench')
      assert.ok((await owner.models()).disabled)
      await assert.rejects(owner.changeModels(connection('http://127.0.0.1/v1')))
      assert.equal(readFileSync(file, 'utf8'), '{"bad":true}')
    } finally {
      await host.close()
    }
  }
})
