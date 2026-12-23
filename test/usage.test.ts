import test from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { Client } from '../src/protocol/client.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { tokens } from '../src/protocol/usage.ts'
import { startHost } from '../src/host/server.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { usageReport } from '../src/host/usage.ts'
import { chatService, connection } from './fixtures/chat-service.ts'
import { temp, until } from './helpers.ts'

const reported = {
  prompt_tokens: 120,
  completion_tokens: 24,
  total_tokens: 144,
  prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 },
  completion_tokens_details: { reasoning_tokens: 12 },
}
test('Pi accounting includes cache once and flags missing and partial usage across retries, restarts and copied history', async (t) => {
  const service = await chatService(
    (_body, i) => {
      if (i === 0) return { status: 400, error: 'test refusal' }
      if (i === 3) return { tool: 'ask_user', args: { question: '确认？' } }
      return { text: '已核对' }
    },
    { usage: (i) => (i === 1 || i === 4 ? reported : undefined) },
  )
  const options = { root: temp(t), port: 0, modelEnv: { CW_OLLAMA: '0' } }
  let host = await startHost(options)
  t.after(async () => {
    await host.close()
    await service.close()
  })
  const client = new Client(host.url, host.secret)
  await client.changeModels(connection(service.baseUrl))
  const home = await client.home()
  const send = (action: Action) => client.dispatch(envelope(home, action))
  const cmd = envelope(home, { kind: 'task.start', agentId: 'default', text: '检查库存' })
  const first = await client.dispatch(cmd)
  const tid = first.taskId!
  const current = () => client.item(tid)
  assert.deepEqual(await client.dispatch(cmd), first)
  await until(async () => (await current()).task.status === 'failed')
  assert.equal((await client.usage()).models[0]?.missing, 1)
  await send({ kind: 'run.retry', taskId: tid, turnId: first.turnId! })
  await until(async () => (await current()).task.status === 'done')
  const retry = (await current()).turns[0]!.usage!
  assert.equal(retry.input, 50)
  assert.equal(retry.output, 24)
  assert.equal(retry.cacheRead, 60)
  assert.equal(retry.cacheWrite, 10)
  assert.equal(retry.reasoning, 12)
  assert.equal(tokens(retry), 144)
  assert.equal(retry.cost, undefined)
  await send({ kind: 'task.branch', taskId: tid, mode: 'fork' })
  await send({ kind: 'task.send', taskId: tid, text: '再次核对' })
  await until(async () => (await current()).task.status === 'done')
  assert.equal((await current()).turns.at(-1)?.usage, undefined)
  await send({ kind: 'task.send', taskId: tid, text: '帮我确认' })
  const q = await until(async () => (await current()).turns.at(-1)?.requests[0])
  const turn = (await current()).turns.at(-1)!
  await send({
    kind: 'request.respond',
    requestId: q.id,
    revision: q.revision,
    turnId: turn.id,
    taskId: tid,
    attempt: 1,
    answer: '确认',
  })
  await until(async () => (await current()).task.status === 'done')
  assert.equal((await current()).turns.at(-1)?.usage?.partial, true)
  await host.close()
  host = await startHost(options)
  const resumed = new Client(host.url, host.secret)
  await assert.rejects(resumed.usage(-1), /1 至 90/)
  const report = await resumed.usage()
  assert.equal(report.models.length, 1)
  const row = report.models[0]!
  assert.equal(row.attempts, 4)
  assert.equal(row.failed, 1)
  assert.equal(row.missing, 2)
  assert.equal(row.partial, 1)
  assert.equal(row.unpriced, 2)
  assert.equal(tokens(row.usage!), 288)
  assert.equal(row.usage!.cost, undefined)
  assert.deepEqual(
    report.recent.map((r) => r.attempt),
    [1, 1, 2, 1],
  )
  assert.deepEqual(new Set(report.recent.map((r) => r.taskId)), new Set([tid]))
})
test('built-in local operations do not appear as unreported model calls', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const receipt = work.dispatch(
    localOwner,
    envelope(db.identity, { kind: 'task.start', agentId: 'default', text: '/笔记 核对' }),
  )
  work.finish(receipt.turnId!, { reply: 'ok', status: 'done' })
  assert.deepEqual(usageReport(db, 7).models, [])
})
