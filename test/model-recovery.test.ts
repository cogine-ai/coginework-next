import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { attach } from '../src/host/files/resources.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor, compatible } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { chatService } from './fixtures/chat-service.ts'
import { temp, until } from './helpers.ts'

// The Ollama stream can carry a normal text prefix followed by this error,
// without a usable function call. It happened after a late change of input.
const malformed = 'XML syntax error on line 11: element <function> closed by </parameter>'
const broken = { text: '现在生成工作簿。', streamError: malformed }
const summarize = { tool: 'summarize_table', args: { source: '1', region: '华东' } }
async function setup(t: TestContext, respond: Parameters<typeof chatService>[0], provider = 'ollama') {
  const service = await chatService(respond, { id: 'qwen3.8:latest' })
  const db = new Store(temp(t))
  const models = createModels()
  models.setProvider(
    compatible({
      id: provider,
      name: 'local',
      baseUrl: service.baseUrl,
      models: [{ id: service.model, window: 32768, vision: false }],
    }),
  )
  const work = new Work(db, catalogFor(models, provider + '/' + service.model))
  let runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
    await service.close()
  })
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const file = attach(db, 'orders.csv', readFileSync('examples/materials/orders.csv'))
  const receipt = send({
    kind: 'task.start',
    agentId: 'default',
    text: '请生成华东订单表',
    files: [file.id],
  })
  const taskId = receipt.taskId!,
    turnId = receipt.turnId!
  function item() {
    return work.item(taskId)
  }
  async function settled() {
    await until(() => !item().task.active, 'terminal result')
    return item().turns[0]!
  }
  return {
    calls: service.calls,
    settled,
    item,
    send,
    taskId,
    turnId,
    retrying: () => runtime.live.get(taskId)?.modelWait?.phase === 'retry',
    async restart() {
      await runtime.close()
      runtime = await openRuntime(work)
    },
  }
}

test('a malformed Ollama tool call retries only that generation after restart and hands off one real workbook', async (t) => {
  const { calls, settled, item, retrying, restart } = await setup(t, (_, i) => {
    if (i === 0) return { tool: 'read_material', args: { source: '1' } }
    if (i === 1) return broken
    if (i === 2) return summarize
    return { text: '已生成 2350 元的工作簿。' }
  })
  await until(() => retrying() || !item().task.active)
  assert.equal(retrying(), true, item().turns[0]?.error)
  await restart()
  const turn = await settled()
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.reply, '已生成 2350 元的工作簿。')
  assert.equal(turn.attempt, 1)
  assert.deepEqual(
    turn.steps.map((s) => [s.name, s.status]),
    [
      ['read_material', 'done'],
      ['summarize_table', 'done'],
    ],
  )
  assert.equal(item().turns.length, 1)
  assert.equal(item().artifacts.length, 1)
  assert.deepEqual(
    item().artifacts[0]!.editions.map((e) => e.report),
    [{ net: 2350, rows: 4, gross: 2950, refund: 600 }],
  )
  assert.equal(calls.length, 4)
  const figures = JSON.stringify(calls[3]!.messages)
  assert.match(figures, /服务 \| 850\.00 \| 1,150\.00 \| 300\.00 \| 2/)
  assert.match(figures, /合计 \| 2,350\.00 \| 2,950\.00 \| 600\.00 \| 4/)
  const retry = JSON.stringify(calls[2]!.messages)
  assert.doesNotMatch(retry, /XML syntax|现在生成工作簿/)
  assert.equal(retry.split('请生成华东订单表').length, 2)
  assert.equal(calls[2]!.messages.filter((m) => m.role === 'tool').length, 1)
  assert.match(retry, /重新生成.*工具调用/)
  assert.doesNotMatch(JSON.stringify(calls[3]!.messages), /重新生成.*工具调用/)
  assert.ok(turn.usage?.partial)
})

test('repeated malformed responses stop after the Pi budget and keep a human-readable cause', async (t) => {
  const { settled, calls, item } = await setup(t, () => broken)
  const turn = await settled()
  assert.equal(turn.status, 'failed')
  assert.equal(calls.length, 2)
  assert.equal(item().artifacts.length, 0)
  assert.match(turn.error ?? '', /工具调用.*重试/)
  assert.doesNotMatch(turn.error ?? '', /XML|function|MALFORMED/)
})

test('stopping during the malformed-call backoff cancels the retry and remains stopped on reopen', async (t) => {
  const { item, retrying, settled, calls, taskId, turnId, send, restart } = await setup(t, () => broken)
  await until(() => retrying() || !item().task.active)
  assert.equal(retrying(), true)
  send({ kind: 'run.stop', taskId, turnId, attempt: 1 })
  assert.equal((await settled()).status, 'stopped')
  await restart()
  assert.equal((await settled()).status, 'stopped')
  assert.equal(calls.length, 1)
})

test('a completed file stays available on a later parse failure without replaying the operation', async (t) => {
  const { item, settled, calls } = await setup(t, (_, i) => (i === 0 ? summarize : broken))
  const turn = await settled()
  assert.equal(turn.status, 'failed')
  assert.equal(calls.length, 2)
  assert.equal(item().artifacts[0]?.editions.length, 1)
  assert.equal(item().artifacts[0]?.editions[0]?.report?.net, 2350)
  assert.match(turn.error ?? '', /工具调用.*核对/)
})

test('a provider with the same model name and unrelated XML failures do not opt in', async (t) => {
  for (const [provider, streamError] of [
    ['custom', malformed],
    ['ollama', 'XML syntax error on line 11: element <article> closed by </p>'],
    ['ollama', 'bad credential'],
  ] as const) {
    const { settled, calls } = await setup(t, () => ({ text: '', streamError }), provider)
    const turn = await settled()
    assert.equal(turn.status, 'failed')
    assert.equal(calls.length, 1)
    assert.equal(turn.error, streamError)
  }
})

test('an amendment during retry blocks the stale tool, then applies once on the next generation', async (t) => {
  const { item, send, taskId, turnId, retrying, settled, calls } = await setup(t, (_, i) => {
    if (i === 0) return broken
    if (i === 1) return summarize
    return { text: '只做核对' }
  })
  await until(retrying, 'retry window')
  send({ kind: 'run.revise', taskId, turnId, revision: 0, text: '只要复核结论，不写文件' })
  const turn = await settled()
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.correction?.state, 'applied')
  assert.equal(item().artifacts.length, 0)
  assert.equal(calls.length, 3)
  assert.doesNotMatch(JSON.stringify(calls[1]!.messages), /只要复核/)
  const next = JSON.stringify(calls[2]!.messages)
  assert.equal(next.split('只要复核').length, 2)
  assert.doesNotMatch(next, /重新生成.*工具调用/)
})

test('a prior human decision prevents automatic recovery from regenerating calls', async (t) => {
  const { item, send, taskId, turnId, settled, calls } = await setup(t, (_, i) =>
    i === 0 ? { tool: 'ask_user', args: { question: '核对哪个月？' } } : broken,
  )
  const q = await until(() => item().turns[0]?.requests[0], 'question')
  send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    answer: '三月',
    revision: q.revision,
  })
  const turn = await settled()
  assert.equal(turn.status, 'failed')
  assert.equal(calls.length, 2)
  assert.equal(turn.requests.length, 1)
  assert.match(turn.error ?? '', /核对/)
})
