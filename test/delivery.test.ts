import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxProvider,
  fauxAssistantMessage as answer,
  fauxToolCall as call,
} from '@earendil-works/pi-ai/providers/faux'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { artifactsFor } from '../src/host/queries.ts'
import { verifiedFiles } from '../src/protocol/delivery.ts'
import { makeText, makeReport } from '../src/host/files/actions.ts'
import { attach, blobPath } from '../src/host/files/resources.ts'
import { temp, until } from './helpers.ts'
function space(t: TestContext) {
  const root = temp(t)
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  const db = new Store(root)
  const work = new Work(db, catalogFor(models, 'faux/faux-1'))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  return { root, db, work, faux, send }
}

test('a text promise never settles as done on empty, invisible or length-limited output', async (t) => {
  const { db, work, faux, send } = space(t)
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  for (const [text, reason] of [
    ['', 'stop'],
    [' \n\u200B ', 'stop'],
    ['', 'length'],
    ['我找到的第二个例外是', 'length'],
  ] as const) {
    let calls = 0
    const truncated = () => {
      calls++
      return answer(text, { stopReason: reason })
    }
    faux.setResponses([truncated, truncated])
    const { taskId } = send({
      kind: 'task.start',
      agentId: 'default',
      text: '说明哪些任务不能自动恢复',
    })
    await until(() => !work.item(taskId!).task.active)
    const turn = work.item(taskId!).turns[0]!
    assert.equal(turn.status, 'failed', JSON.stringify({ text, reason }))
    assert.match(turn.error!, reason === 'length' ? /截断/ : /没有.*正文/)
    if (text.startsWith('我')) assert.equal(turn.reply, text)
    assert.equal(calls, 2, 'only one attempt to recover the reply')
  }
})

test('explicit output permits a single repair and requires a readable edition, plain chat never enters this path', async (t) => {
  const { db, work, faux, send } = space(t)
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  faux.setResponses([
    answer('你好'),
    answer('已生成文件'),
    answer([call('write_document', { name: '资料.md', body: '核对正文' })], { stopReason: 'toolUse' }),
    answer('已生成文档'),
    answer('工作簿已完成'),
    answer('我只生成了文字'),
  ])
  const taskId = send({ kind: 'task.start', agentId: 'default', text: '你好' }).taskId!
  const finished = async () => {
    await until(() => !work.item(taskId).task.active)
    return work.item(taskId).turns.at(-1)!
  }
  const plain = await finished()
  assert.equal(plain.reply, '你好')
  assert.equal(plain.repair, undefined)
  send({ kind: 'task.send', text: '整理一下', required: 'document', taskId })
  const repaired = await finished()
  assert.equal(repaired.status, 'done', repaired.error)
  assert.equal(repaired.repair?.attempt, 1)
  assert.equal(repaired.verified?.name, '资料.md')
  send({ kind: 'task.send', text: '再给我一张表', required: 'workbook', taskId })
  const failed = await finished()
  assert.equal(failed.status, 'failed')
  assert.match(failed.error!, /未生成.*工作簿/)
  assert.equal(failed.verified, undefined)
  assert.equal(work.item(taskId).task.status, 'failed')
})

test('stale editions from a previous attempt and pre-correction editions cannot satisfy new work', (t) => {
  const { work, db, send } = space(t)
  t.after(() => db.close())
  const first = send({ kind: 'task.start', agentId: 'default', text: 'first', required: 'document' })
  const taskId = first.taskId!,
    turnId = first.turnId!
  const job = { turnId, taskId, attempt: 1 }
  makeText(work, job, '笔记.md', 'old')
  send({ kind: 'run.revise', ...job, text: 'change', revision: 0 })
  work.progress(job, (t) => {
    t.correction!.state = 'applied'
  })
  work.finish(turnId, { status: 'done', reply: 'already made' })
  assert.equal(work.item(taskId).task.status, 'failed')
  send({ kind: 'run.retry', ...job })
  work.finish(turnId, { status: 'done', reply: 'already made' }, 2)
  assert.equal(work.item(taskId).task.status, 'failed')
  send({ kind: 'run.retry', ...job, attempt: 2 })
  const file = work.item(taskId).artifacts[0]!
  const third = { ...job, attempt: 3 }
  assert.equal(work.current(third)?.correction?.text, 'change')
  assert.equal(work.current(third)?.correction?.state, 'received')
  assert.throws(
    () => makeText(work, third, file.name, 'stale', file.id, file.version),
    /本轮要求已变更/,
  )
  work.progress(third, (t) => {
    t.correction!.state = 'applied'
  })
  makeText(work, { ...job, attempt: 3 }, file.name, 'new', file.id, file.version)
  work.finish(turnId, { status: 'done', reply: 'ok' }, 3)
  assert.equal(work.item(taskId).turns[0]?.verified?.version, 2)
  const next = send({ kind: 'task.send', taskId, text: 'third', required: 'document' }).turnId!
  makeText(work, { turnId: next, taskId, attempt: 1 }, file.name, 'third', file.id, 2)
  work.finish(next, { status: 'done', reply: 'newer' })
  assert.equal(work.item(taskId).turns[1]!.verified?.version, 3)
  assert.equal(artifactsFor(db, taskId, [next])[0]!.id, file.id)
  const fork = send({ kind: 'task.branch', mode: 'fork', taskId, fromTurn: next }).taskId!
  const copy = work.item(fork).turns.at(-1)!
  assert.equal(artifactsFor(db, fork, [copy.id])[0]?.version, 3)
  assert.notEqual(artifactsFor(db, fork, [copy.id])[0]?.id, file.id)
  assert.equal(artifactsFor(db, taskId, [copy.id]).length, 0)
})

test('changed bytes after report creation block success and queued work', (t) => {
  const { work, db, send } = space(t)
  t.after(() => db.close())
  const taskId = send({
    kind: 'task.start',
    agentId: 'default',
    text: 'write',
    required: 'document',
  }).taskId!
  const turnId = work.item(taskId).task.active!
  makeText(work, { turnId, taskId, attempt: 1 }, 'memo.md', 'abc')
  const file = work.item(taskId).artifacts[0]!.editions[0]!.resource
  writeFileSync(blobPath(db, file.hash), 'cba')
  send({ kind: 'task.send', taskId, text: 'send a follow-up' })
  work.finish(turnId, { status: 'done', reply: 'ok' })
  const result = work.item(taskId)
  assert.equal(result.task.status, 'failed')
  assert.equal(result.task.paused, true)
  assert.equal(result.turns[1]!.status, 'queued')
  assert.match(result.turns[0]!.error!, /核对/)
})

test('a text writer cannot satisfy an Excel attempt with a renamed note, even if the model claims success', async (t) => {
  const { db, work, faux, send } = space(t)
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  let feedback = ''
  faux.setResponses([
    answer(
      [call('write_document', { name: '明细.XLSX', body: '|名称|金额|\n|---|---|\n|订单|2350|' })],
      { stopReason: 'toolUse' },
    ),
    (req) => {
      feedback = JSON.stringify(req.messages)
      return answer('已生成工作簿。')
    },
    answer('明细.xlsx 在侧栏。'),
    answer('只回复文字。'),
  ])
  const taskId = send({ kind: 'task.start', agentId: 'default', text: '给我一张表' }).taskId!
  await until(() => !work.item(taskId).task.active)
  const item = work.item(taskId),
    turn = item.turns[0]!
  assert.equal(item.artifacts.length, 0)
  assert.match(feedback, /summarize_table/)
  assert.equal(turn.steps[0]!.status, 'error')
  assert.equal(turn.status, 'failed')
  assert.match(turn.error!, /未生成.*工作簿/)
  assert.equal(turn.repair?.revision, 0)
  assert.equal(turn.required, undefined)
  send({ kind: 'task.send', taskId, text: '改为只说结论' })
  await until(() => !work.item(taskId).task.active)
  assert.equal(work.item(taskId).turns[1]?.status, 'done')
})

test('an incorrect writer can recover once via the table tool and deliver the actual XLSX from the selected source', async (t) => {
  const { db, work, faux, send } = space(t)
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  const input = attach(db, '订单表.csv', readFileSync('examples/materials/orders.csv'))
  faux.setResponses([
    answer([call('write_document', { name: '订单表.xlsx', body: '文字代替不了原件' })], {
      stopReason: 'toolUse',
    }),
    answer('已经完成'),
    answer([call('summarize_table', { source: '1', region: '华东' })], { stopReason: 'toolUse' }),
    answer('交付工作簿'),
  ])
  const taskId = send({
    kind: 'task.start',
    agentId: 'default',
    text: '汇总华东订单',
    files: [input.id],
  }).taskId!
  await until(() => !work.item(taskId).task.active)
  const item = work.item(taskId),
    turn = item.turns[0]!
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.required, undefined)
  assert.equal(turn.verified?.name, '华东净额汇总.xlsx')
  assert.equal(item.artifacts.length, 1)
  assert.equal(item.artifacts[0]?.derivedFrom?.resource.id, input.id)
  assert.deepEqual(
    turn.steps.map((s) => s.status),
    ['error', 'done'],
  )
  assert.equal(item.artifacts[0]?.editions[0]?.report?.net, 2350)
})

test('a rejected PDF stays unfulfilled through a retry, a new instruction clears the failed operation', (t) => {
  const { db, work, send } = space(t)
  t.after(() => db.close())
  const first = send({ kind: 'task.start', agentId: 'default', text: '填表' })
  const taskId = first.taskId!,
    turnId = first.turnId!,
    job = { taskId, turnId, attempt: 1 }
  assert.throws(() => makeText(work, job, '登记表.PdF  ', '第一行'), /fill_pdf/)
  work.finish(turnId, { status: 'done', reply: '已完成' })
  assert.equal(work.item(taskId).turns[0]?.status, 'failed')
  assert.equal(work.item(taskId).artifacts.length, 0)
  send({ kind: 'run.retry', ...job })
  work.finish(turnId, { status: 'done', reply: '还是文字' }, 2)
  assert.equal(work.item(taskId).turns[0]?.status, 'failed')
  send({ kind: 'run.retry', taskId, turnId, attempt: 2 })
  send({ kind: 'run.revise', taskId, turnId, attempt: 3, revision: 0, text: '只要结论' })
  work.finish(turnId, { status: 'done', reply: '最新结论' }, 3)
  assert.equal(work.item(taskId).turns[0]?.status, 'done')
})

test('late delivery selection survives stale edits, later notes and a retry without changing the original prompt', async (t) => {
  const { db, work, send } = space(t)
  t.after(() => db.close())
  const first = send({ kind: 'task.start', agentId: 'default', text: '核对', required: 'document' })
  const taskId = first.taskId!,
    turnId = first.turnId!
  const base = { kind: 'run.revise', taskId, turnId, revision: 0, attempt: 1, text: '' } as const
  const change = envelope(db.identity, { ...base, required: 'workbook' })
  const accepted = work.dispatch(localOwner, change)
  assert.deepEqual(work.dispatch(localOwner, change), accepted)
  assert.throws(() => send({ ...base, required: null }), /其他设备/)
  send({ ...base, revision: 1, text: '只看华东' })
  let turn = work.item(taskId).turns[0]!
  assert.equal(turn.text, '核对')
  assert.equal(turn.required, 'workbook')
  assert.equal(turn.previousCorrections?.[0]?.required, 'workbook')
  assert.equal(turn.correction?.required, undefined)
  work.finish(turnId, { status: 'done', reply: '失效的旧回复' })
  assert.equal(work.item(taskId).turns[0]?.status, 'failed')
  send({ kind: 'run.retry', taskId, turnId, attempt: 1 })
  turn = work.item(taskId).turns[0]!
  assert.equal(turn.required, 'workbook')
  assert.throws(() => send({ ...base, revision: 2, required: null }), /运行已更新/)
  send({ ...base, revision: 2, attempt: 2, required: null })
  assert.throws(() => send({ ...base, revision: 3, attempt: 2, required: null }), /输入/)
  const current = work.item(taskId).turns[0]!
  assert.equal(current.required, undefined)
  assert.equal(current.correction?.required, null)
  work.finish(turnId, { status: 'done', reply: '简要结论' }, 2)
  assert.equal(work.item(taskId).turns[0]?.status, 'done')
})

test('an intact second file cannot hide a corrupt first file under the same delivery requirement', (t) => {
  const { work, db, send } = space(t)
  t.after(() => db.close())
  const { taskId, turnId } = send({
    kind: 'task.start',
    agentId: 'default',
    text: '正文与附录',
    required: 'document',
  })
  const job = { taskId: taskId!, turnId: turnId!, attempt: 1 }
  makeText(work, job, '正文.md', 'abc')
  const original = work.item(job.taskId).artifacts[0]!
  makeText(work, job, '附录.md', 'xyz')
  const [latest] = artifactsFor(db, job.taskId, [job.turnId])
  assert.equal(latest!.name, '附录.md')
  writeFileSync(blobPath(db, original.editions[0]!.resource.hash), 'cba')
  work.finish(job.turnId, { status: 'done', reply: '正文和附录均可下载' })
  const turn = work.item(job.taskId).turns[0]!
  assert.equal(turn.status, 'failed')
  assert.equal(turn.verified, undefined)
  assert.match(turn.error!, /正文\.md/)
})

test('only final matching editions receive receipts, including on a fork and a legacy receipt', async (t) => {
  const { work, db, send } = space(t)
  t.after(() => db.close())
  const source = attach(db, 'orders.csv', readFileSync('examples/materials/orders.csv'))
  const start = send({
    kind: 'task.start',
    agentId: 'default',
    text: '正文与附录',
    files: [source.id],
    required: 'document',
  })
  const taskId = start.taskId!,
    turnId = start.turnId!,
    job = { taskId, turnId, attempt: 1 }
  makeText(work, job, '正文.md', 'first')
  const body = work.item(taskId).artifacts[0]!
  makeText(work, job, '正文.md', 'final', body.id, body.version)
  makeText(work, job, '附录.md', 'appendix')
  await makeReport(work, job, source.id, '华东')
  work.finish(turnId, { status: 'done', reply: '两份文件' })
  const check = (item: ReturnType<typeof work.item>) => {
    const turn = item.turns[0]!
    assert.equal(turn.status, 'done', turn.error)
    const receipts = verifiedFiles(turn)
    assert.equal(receipts.length, 2)
    for (const a of item.artifacts) {
      const last = a.editions.at(-1)!
      const receipt = receipts.find((r) => r.resourceId === last.resource.id)
      if (a.kind === 'workbook') assert.equal(receipt, undefined)
      else {
        assert.equal(receipt?.hash, last.resource.hash)
        assert.equal(receipt?.version, a.name === '正文.md' ? 2 : 1)
      }
    }
    const [single] = receipts
    assert.deepEqual(verifiedFiles({ verified: single }), [single])
  }
  check(work.item(taskId))
  const branch = send({ kind: 'task.branch', mode: 'fork', taskId, fromTurn: turnId }).taskId!
  check(work.item(branch))
})

test('a correct workbook does not certify damaged source bytes', async (t) => {
  const { work, db, send } = space(t)
  t.after(() => db.close())
  const source = attach(db, 'orders.csv', readFileSync('examples/materials/orders.csv'))
  const start = send({
    kind: 'task.start',
    agentId: 'default',
    text: '华东',
    files: [source.id],
    required: 'workbook',
  })
  const taskId = start.taskId!,
    turnId = start.turnId!
  await makeReport(work, { turnId, taskId, attempt: 1 }, source.id, '华东')
  writeFileSync(blobPath(db, source.hash), Buffer.alloc(source.size))
  work.finish(turnId, { status: 'done', reply: '已交付' })
  const turn = work.item(taskId).turns[0]!
  assert.equal(turn.status, 'failed')
  assert.equal(turn.verified, undefined)
  assert.match(turn.error!, /来源/)
})
