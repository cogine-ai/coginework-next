import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { until } from './helpers.ts'
import { savingMethod, methodProposal } from '../src/host/method-changes.ts'
import { envelope } from '../src/protocol/commands.ts'

const old = { name: '工单摘录', description: '保留编号', instructions: '只给编号和处理时间。' }
const draft = { ...old, instructions: '先列区域，再列编号和处理时间。缺区域写待补。' }
const create = { kind: 'method.save', agentId: 'default', revision: 0, enabled: true, ...old } as const
async function proposed(t: TestContext) {
  const a = await agent(t, (req, i) => {
    if (i === 0) return { text: 'UG-19，14:20。' }
    if (i === 1) return { tool: 'save_method', args: draft }
    if (JSON.stringify(req.messages).includes('UM-52')) return { text: '待补，UM-52，18:30' }
    return { text: '我已经更新了正在用的方法。' }
  })
  const methodId = a.send(create).entityId!
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '摘录工单 UG-19，北区，14:20。',
    methodId,
    methodRevision: 1,
  }).taskId!
  const first = await a.result(taskId)
  assert.equal(first.method?.id, methodId)
  a.send({
    kind: 'task.send',
    taskId,
    text: '以后先写区域，缺失写待补。请更新正在用的方法，不要另存副本。',
  })
  const current = () => a.work.item(taskId).turns.at(-1)!
  await until(() => ['waiting', 'done', 'failed'].includes(current().status))
  const turn = current()
  assert.equal(turn.status, 'waiting', JSON.stringify(turn.steps))
  const q = turn.requests.at(-1)!
  assert.equal(q.methodChange?.base?.id, methodId)
  assert.match(q.detail, /− 只给编号/)
  assert.match(q.detail, /\+ 先列区域/)
  assert.ok(a.calls[1]!.tools?.some((t) => t.function.name === 'save_method'))
  const link = { taskId, turnId: turn.id, revision: turn.revision, requestId: q.id }
  async function decide(answer: string) {
    a.send({ kind: 'request.respond', ...link, answer })
    return await a.result(taskId)
  }
  return { ...a, link, methodId, taskId, q, decide, current, first }
}

test('a corrected method can be tried on a separate input first and saved as the next version under one identity', async (t) => {
  const a = await proposed(t)
  await a.restart()
  const trial = { kind: 'method.try' as const, ...a.link, text: '工单 UM-52，18:30。' }
  assert.throws(
    () => a.work.dispatch({ access: 'control', subject: 'peer' }, envelope(a.db.identity, trial)),
    /主机/,
  )
  const id = a.send(trial).taskId!
  const testTurn = await a.result(id)
  assert.equal(testTurn.methodTrial?.taskId, a.taskId)
  assert.match(testTurn.reply, /待补，UM-52/)
  assert.equal(a.current().status, 'waiting')
  assert.equal(a.db.require('methods', a.methodId).revision, 1)
  const input = a.calls[2]!
  assert.match(JSON.stringify(input.messages), /缺区域写待补/)
  assert.doesNotMatch(JSON.stringify(input.messages), /UG-19/)
  assert.ok(
    !input.tools?.some((t) =>
      ['save_method', 'plan_once', 'mcp_call', 'remember_preference'].includes(t.function.name),
    ),
  )
  await a.restart()
  const done = await a.decide('允许一次')
  assert.equal(done.status, 'done', done.error)
  assert.equal(done.outcome?.state, 'delivered', JSON.stringify(done.outcome))
  assert.equal(done.requests.at(-1)?.methodChange?.saved?.id, a.methodId, JSON.stringify(done.steps))
  const methods = a.db.list('methods')
  assert.equal(methods.length, 1)
  assert.equal(methods[0]!.revision, 2)
  assert.equal(methods[0]!.instructions, draft.instructions)
  assert.equal(a.db.require('plans', a.first.id).method?.instructions, old.instructions)
  assert.equal(a.db.list('versions', 'AND parent=?', a.methodId).length, 2)
  assert.throws(() => a.send(trial), /已经处理|已失效/)
  const next = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: 'UM-52，18:30。',
    methodId: a.methodId,
    methodRevision: 2,
  }).taskId!
  assert.equal((await a.result(next)).method?.revision, 2)
  assert.match(JSON.stringify(a.calls.at(-1)?.messages), /缺区域写待补/)
})
test('the alternative copy is explicit and leaves the previous identity intact', async (t) => {
  const a = await proposed(t)
  const result = await a.decide('另存为独立方法')
  const saved = result.requests[0]!.methodChange?.saved
  assert.ok(saved, JSON.stringify(result.steps))
  assert.notEqual(saved.id, a.methodId)
  assert.equal(a.db.list('methods').length, 2)
  assert.match(saved.name, /副本/)
  assert.match(result.reply, /另存为.*副本.*保持不变/)
  const next = methodProposal(
    a.db,
    { ...result, id: 'next', requests: [], text: '更新正在使用的方法，补充记录日期。' },
    { ...draft, instructions: '另列日期' },
    '小麦',
  )
  assert.ok(
    'methodChange' in next && next.methodChange?.base?.id === a.methodId,
    'the new copy did not overwrite the original method selection',
  )
  assert.equal(a.db.require('methods', a.methodId).revision, 1)
})

test('an obsolete proposal cannot overwrite a newer revision, even when the user approves the original card', async (t) => {
  const a = await proposed(t)
  a.send({ ...create, methodId: a.methodId, revision: 1, instructions: '同事增加的约定。' })
  const result = await a.decide('允许一次')
  assert.equal(result.requests[0]?.methodChange?.saved, undefined)
  assert.equal(a.db.list('methods').length, 1)
  assert.equal(a.db.require('methods', a.methodId).instructions, '同事增加的约定。')
  assert.match(JSON.stringify(result.steps), /改版|新版本/)
  assert.match(result.reply, /改版|新版本/)
  assert.equal(result.outcome?.state, 'partial')
  assert.match(result.methodGap!, /未覆盖/)
})

test('one-off corrections, rejection and a same-named unused method do not change what the agent learned', async (t) => {
  const a = await proposed(t)
  const turn = a.current()
  assert.equal(savingMethod(a.db, { ...turn, text: '只改这次，不要修改方法。' }), false)
  const other = a.send(create).entityId!
  const offer = methodProposal(a.db, { ...turn, text: '更新方法，加上区域。' }, draft, '小麦')
  assert.ok('methodChange' in offer && offer.methodChange?.base?.id === a.methodId)
  assert.notEqual(other, a.methodId)
  const declined = await a.decide('拒绝')
  assert.match(declined.reply, /取消.*没有保存/)
  assert.equal(declined.methodGap, undefined)
  assert.ok(a.db.list('methods').every((m) => m.revision === 1))
  const rejected = methodProposal(a.db, a.current(), draft, '小麦')
  assert.ok('block' in rejected)
})

test('a verbal promise cannot count as saving a method, and a negative copy instruction preserves identity', async (t) => {
  const a = await agent(t, (_, i) => ({ text: i ? '我已更新方法。' : 'XT6。' }))
  const id = a.send(create).entityId!
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '编号 XT6',
    methodId: id,
    methodRevision: 1,
  }).taskId!
  await a.result(taskId)
  a.send({ kind: 'task.send', taskId, text: '请修改正在用的方法，补上项目号。不要另存为新方法。' })
  const v = await a.result(taskId)
  assert.equal(a.calls.length, 3)
  assert.ok(v.methodGap)
  assert.match(v.reply, /没有保存/)
  assert.equal(v.outcome?.state, 'partial')
  const proposed = methodProposal(a.db, v, draft, '小麦')
  assert.ok('methodChange' in proposed && proposed.methodChange?.base?.id === id)
  assert.equal(a.db.list('methods').length, 1)
  assert.equal(a.db.require('methods', id).revision, 1)
  assert.equal(savingMethod(a.db, { ...v, text: '如何更新方法？' }), false)
})
