import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxProvider,
  fauxAssistantMessage as answer,
  fauxToolCall as call,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux'
import { tokens } from '../src/protocol/usage.ts'
import { usageReport } from '../src/host/usage.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { temp, until } from './helpers.ts'

test('Pi compaction can omit a source and then retrieve the exact original from this task after a restart', async (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const models = createModels()
  const faux = fauxProvider({
    tokensPerSecond: 0,
    models: [{ id: 'small', contextWindow: 18300, maxTokens: 2048 }],
  })
  models.setProvider(faux.provider)
  const work = new Work(db, catalogFor(models, 'faux/small'))
  let runtime = await openRuntime(work)
  t.after(() => runtime.close())
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const original = '核对依据是单号 NQ-7329'
  let compacted = 0,
    absent = false,
    found = false
  const respond: FauxResponseFactory = (ctx) => {
    const text = JSON.stringify(ctx.messages)
    if (text.includes('Create a structured context checkpoint summary')) {
      compacted++
      return answer('摘要保留了项目方向，单号需要查原文。')
    }
    if (text.includes('请找回第一轮的单号')) {
      if (ctx.messages.at(-1)?.role === 'toolResult') {
        found = JSON.stringify(ctx.messages.at(-1)).includes(original)
        return answer(found ? 'NQ-7329' : '找不到原件')
      }
      absent = !text.includes(original)
      return answer([call('recall', { keyword: '核对依据' }, { id: 'look' })], {
        stopReason: 'toolUse',
      })
    }
    return answer('已收到这一批。')
  }
  faux.setResponses(Array.from({ length: 30 }, () => respond))
  const taskId = send({
    kind: 'task.start',
    agentId: 'default',
    text: '材料'.repeat(2200) + original,
  }).taskId!
  const done = async () => {
    await until(() => !work.item(taskId).task.active)
    const last = work.item(taskId).turns.at(-1)!
    assert.equal(last.status, 'done', last.error)
  }
  await done()
  for (let n = 0; n < 7 && compacted === 0; n++) {
    send({ kind: 'task.send', taskId, text: n + '-工作记录 ' + 'Material number 1930. '.repeat(670) })
    await done()
  }
  assert.ok(compacted > 0, 'the actual Pi compaction request must run')
  await runtime.close()
  runtime = await openRuntime(work)
  send({ kind: 'task.send', taskId, text: '请找回第一轮的单号' })
  await done()
  assert.ok(absent, 'the original text was not present in the compacted prompt')
  assert.ok(found)
  const last = work.item(taskId).turns.at(-1)!
  const totals = usageReport(db, 7).models[0]!
  const turns = work.item(taskId).turns
  assert.equal(totals.attempts, turns.length)
  assert.equal(totals.missing, 0)
  assert.equal(
    tokens(totals.usage!),
    turns.reduce((n, t) => n + tokens(t.usage!), 0),
  )
  assert.ok(tokens(totals.usage!) > 18300)
  assert.equal(last.reply, 'NQ-7329')
  assert.ok(last.steps.some((s) => s.name === 'recall' && s.status === 'done'))
})
