import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { plugins } from '../src/host/extensions/plugins.ts'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/envelope.ts'
import { temp, until } from './helpers.ts'
import { chatService } from './fixtures/chat-service.ts'

const file = resolve('examples/variance.mjs')
test('only explicit compatible entry points register, same-id duplicates and unsafe tools are isolated', async (t) => {
  const root = temp(t)
  const source = readFileSync(file, 'utf8')
  const v2 = join(root, 'next.mjs'),
    bad = join(root, 'bad.mjs'),
    unsafe = join(root, 'unsafe.mjs')
  writeFileSync(v2, source.replace('1.0.0', '1.1.0'))
  writeFileSync(bad, source.replace('api: 1', 'api: 9'))
  writeFileSync(unsafe, source.replace("'safe'", "'unsafe'"))
  assert.deepEqual((await plugins([])).tools, [])
  const dir = await plugins([file, file, bad, unsafe, join(root, 'missing.mjs')])
  assert.equal(dir.entries.filter((e) => e.available).length, 1)
  assert.equal(dir.entries.filter((e) => !e.available).length, 4)
  assert.equal(dir.tools.length, 2)
  const next = await plugins([v2])
  assert.notEqual(next.tools[0]!.name, dir.tools[0]!.name)
  assert.equal(next.tools[1]!.name, 'load_plugin')
})

test('Pi Durable loads only the requested tool schemas and a subsequent ordinary turn stays small', async (t) => {
  const root = temp(t)
  let native = ''
  const provider = await chatService((req, i) => {
    if (i === 0) return { tool: 'load_plugin', args: { id: 'finance' } }
    if (i === 1) {
      native =
        req.tools?.find((t) => t.function.name.startsWith('cw_finance_variance_'))?.function.name ?? ''
      if (native) return { tool: native, args: { budget: 10000, actual: 12345 } }
      return { text: '没有载入' }
    }
    if (i === 2)
      return {
        text: req.messages.at(-1)?.content.includes('2345 分') ? '超支 23.45 元' : '执行结果不符',
      }
    return { text: '你好' }
  })
  const options = {
    root,
    port: 0,
    modelEnv: { CW_OLLAMA: '0', CW_BASE_URL: provider.baseUrl, CW_MODEL: provider.model },
  }
  let host = await startHost({ ...options, plugins: [file] })
  t.after(async () => {
    await host.close()
    await provider.close()
  })
  let client = new Client(host.url, host.secret)
  const home = await client.home()
  assert.equal(home.extensions[0]?.name, 'finance · 1.0.0')
  const taskId = (
    await client.dispatch(
      envelope(home, {
        kind: 'task.start',
        agentId: 'default',
        text: '预算一百元，实际一百二十三元四角五分',
      }),
    )
  ).taskId!
  async function finished() {
    return until(async () => {
      const item = await client.item(taskId)
      return !item.task.active && item.turns.at(-1)
    })
  }
  const first = await finished()
  assert.equal(first.reply, '超支 23.45 元')
  assert.deepEqual(
    first.steps.map((s) => s.name),
    ['load_plugin', native],
  )
  assert.match(native, /^cw_finance_variance_[a-f0-9]{12}$/)
  assert.equal(
    provider.calls[0]!.tools?.some((t) => t.function.name === native),
    false,
  )
  assert.equal(
    provider.calls[1]!.tools?.some((t) => t.function.name === native),
    true,
  )
  await client.dispatch(envelope(home, { kind: 'task.send', taskId, text: '你好' }))
  const next = await finished()
  assert.equal(next.reply, '你好')
  assert.equal(
    provider.calls[3]!.tools?.some((t) => t.function.name === native),
    false,
  )
  assert.equal(provider.calls.length, 4)
  await host.close()
  host = await startHost(options)
  client = new Client(host.url, host.secret)
  assert.equal((await client.home()).extensions.length, 0)
  await client.dispatch(envelope(home, { kind: 'task.send', taskId, text: '再见' }))
  assert.equal((await finished()).reply, '你好')
  assert.ok(
    !provider.calls
      .at(-1)
      ?.tools?.some((t) => t.function.name === 'load_plugin' || t.function.name === native),
  )
  assert.equal((await client.item(taskId)).turns[0]!.reply, '超支 23.45 元')
})
