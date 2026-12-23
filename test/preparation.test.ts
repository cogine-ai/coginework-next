import test from 'node:test'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { until } from './helpers.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import { readEdition } from '../src/host/files/artifacts.ts'
import { temp } from './helpers.ts'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
const ask = {
  tool: 'ask_user',
  args: { question: '选哪条线？', prepare: '先核对厚度阈值', prepareFile: '阈值说明.txt' },
}
const read = { tool: 'read_material', args: { source: 'spec.md' } }
const seed = {
  kind: 'task.start',
  agentId: 'default',
  text: '先问我选哪条线，等答复时可以先读 spec.md 整理阈值。',
} as const
function root(app: Awaited<ReturnType<typeof agent>>, t: Parameters<typeof temp>[0]) {
  const folder = temp(t)
  writeFileSync(join(folder, 'spec.md'), '厚度至少 4.7 mm。')
  return connectRoot(app.db, folder).id
}
test('a question stays answerable through independent work, a durable yield and host restart', async (t) => {
  const app = await agent(
    t,
    (req, i) =>
      [
        ask,
        read,
        { tool: 'write_document', args: { name: '阈值说明.txt', body: '至少 4.7 mm' } },
        { tool: 'write_document', args: { name: '最终决定.txt', body: '一线' } },
        { text: '测量说明已准备好。' },
        { text: JSON.stringify(req.messages).includes('三线') ? '三线 · 至少 4.7 mm' : '丢失' },
      ][i] ?? { text: '结束' },
  )
  const start = app.send({ ...seed, roots: [root(app, t)] })
  const taskId = start.taskId!,
    turnId = start.turnId!,
    get = () => app.work.item(taskId)
  const q = await until(() => get().turns[0]?.requests[0])
  assert.equal(q.preparation?.goal, '先核对厚度阈值')
  await until(() => get().turns[0]?.requests[0]?.preparation?.parked)
  assert.equal(get().task.status, 'waiting')
  assert.equal(get().artifacts.length, 1)
  assert.ok(app.calls[1]!.tools?.some((t) => t.function.name === 'write_document'))
  assert.ok(!app.calls[1]!.tools?.some((t) => t.function.name === 'ask_user'))
  assert.equal(readEdition(app.db, taskId, get().artifacts[0]!.id, 1).toString(), '至少 4.7 mm')
  assert.match(get().turns[0]!.steps.findLast((s) => s.status === 'error')!.summary, /答复/)
  await app.restart()
  const action = {
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: '三线',
  } as const
  app.send(action)
  assert.throws(() => app.send(action), /已失效|不再|已经/)
  const turn = await app.result(taskId)
  assert.equal(turn.reply, '三线 · 至少 4.7 mm', JSON.stringify(turn.steps))
  assert.equal(app.calls.length, 6)
  assert.equal(get().artifacts.length, 1)
})
test('a person can unblock useful preparation without answering a normal question', async (t) => {
  const app = await agent(
    t,
    (r, i) =>
      [
        { tool: 'ask_user', args: { question: '选哪条线？' } },
        read,
        { text: '至少 4.7 mm。' },
        { text: '尺寸已查。' },
        { text: JSON.stringify(r.messages).includes('二线') ? '二线' : '无答复' },
      ][i] ?? { text: '结束' },
  )
  const start = app.send({ ...seed, text: '先问我选哪条线。', roots: [root(app, t)] })
  const taskId = start.taskId!,
    turnId = start.turnId!,
    get = () => app.work.item(taskId).turns[0]!
  const q = await until(() => get().requests[0])
  const scope = { taskId, turnId, requestId: q.id, revision: q.revision }
  app.send({ kind: 'request.prepare', ...scope, text: '先独立检查 spec.md。' })
  const waiting = () => get().requests[0]?.preparation
  await until(() => waiting()?.parked)
  assert.match(JSON.stringify(app.calls[1]!.messages), /先独立检查/)
  assert.equal(get().requests[0]?.answer, undefined)
  app.send({ kind: 'request.prepare', ...scope, text: '整理一条给印制人员的摘要。' })
  await until(() => waiting()?.parked && waiting()?.history?.length === 2)
  assert.match(JSON.stringify(app.calls[3]!.messages), /印制人员/)
  app.send({ kind: 'request.respond', ...scope, answer: '二线' })
  assert.equal((await app.result(taskId)).reply, '二线')
})
test('a decision arriving during generation is consumed before a dependent action, even if the model attempted to finish', async (t) => {
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  const app = await agent(t, (req, i) => {
    if (!i) return ask
    if (i === 1) {
      started.resolve()
      return {
        beforeHeaders: release.promise,
        tool: 'write_document',
        args: { name: '决定.txt', body: '尚未知晓' },
      }
    }
    return { text: JSON.stringify(req.messages).includes('六线') ? '改用六线' : '答复未到' }
  })
  const { taskId: id, turnId: turn } = app.send(seed)
  const taskId = id!,
    turnId = turn!
  const q = await until(() => app.work.item(taskId).turns[0]?.requests[0])
  try {
    assert.ok(q.preparation)
    await started.promise
    app.send({
      kind: 'request.respond',
      taskId,
      turnId,
      requestId: q.id,
      revision: q.revision,
      answer: '六线',
    })
  } finally {
    release.resolve()
  }
  const done = await app.result(taskId)
  assert.equal(done.reply, '改用六线')
  assert.equal(app.work.item(taskId).artifacts.length, 0)
})
test('stopping while a question holds the final answer closes it without a late continuation', async (t) => {
  const app = await agent(t, (_, i) => (!i ? ask : { text: '已整理' }))
  const { taskId, turnId } = app.send(seed)
  const get = () => app.work.item(taskId!).turns[0]!
  const q = await until(() => get().requests[0])
  assert.ok(q.preparation)
  await until(() => get().requests[0]?.preparation?.parked)
  app.send({ kind: 'run.stop', taskId: taskId!, turnId: turnId!, attempt: 1 })
  assert.equal((await app.result(taskId!)).status, 'stopped')
  assert.throws(() =>
    app.send({
      kind: 'request.respond',
      taskId: taskId!,
      turnId: turnId!,
      requestId: q.id,
      revision: q.revision,
      answer: '三线',
    }),
  )
})

test('an explicit request to wait can park a direct question and resume without a second model question', async (t) => {
  const app = await agent(t, (req, i) =>
    i === 0
      ? { text: '有日班和夜班。您要选哪一个？' }
      : { text: JSON.stringify(req.messages).includes('夜班胶印') ? '按夜班胶印继续' : '答复丢失' },
  )
  const { taskId, turnId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '比较两班，等我选定后再写交接要求。',
  })
  const get = () => app.work.item(taskId!).turns[0]!
  const q = await until(() => get().requests[0])
  assert.equal(q.yielded, true)
  assert.equal(get().status, 'waiting')
  assert.equal(app.calls.length, 1)
  await app.restart()
  app.send({
    kind: 'request.respond',
    taskId: taskId!,
    turnId: turnId!,
    requestId: q.id,
    revision: q.revision,
    answer: '夜班胶印',
  })
  const result = await app.result(taskId!)
  assert.equal(result.reply, '按夜班胶印继续')
  assert.equal(app.calls.length, 2)
})
test('normal conversation and declined confirmations do not create extra turns or blocked work', async (t) => {
  const app = await agent(t, () => ({ text: '您想看看不同口径吗？' }))
  for (const text of ['请给我两条备选标题。', '不用等我确认，直接给两种口径。']) {
    const id = app.send({ kind: 'task.start', agentId: 'default', text }).taskId!
    assert.equal((await app.result(id)).requests.length, 0)
  }
  assert.equal(app.calls.length, 2)
})

test('a written invitation to choose keeps the quotation and the requested deliverable, even without a question mark', async (t) => {
  const app = await agent(
    t,
    (_, i) =>
      [
        { text: '全天 58 元，半天 36 元。\n\n请回复“全天”或“半天”，我再写入登记。' },
        { tool: 'write_document', args: { name: 'receipt.txt', body: '半天，36 元' } },
        { text: '已登记半天。' },
      ][i] ?? { text: '结束' },
  )
  const { taskId, turnId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '等我选定再把费用写到 receipt.txt。',
  })
  const task = () => app.work.item(taskId!)
  const q = await until(() => task().turns[0]?.requests[0])
  assert.match(q.title, /半天/)
  assert.match(q.detail, /58 元/)
  assert.equal(task().turns[0]!.expected?.[0]?.name, 'receipt.txt')
  assert.equal(task().artifacts.length, 0)
  app.send({
    kind: 'request.respond',
    taskId: taskId!,
    turnId: turnId!,
    requestId: q.id,
    revision: q.revision,
    answer: '选择半天',
  })
  const turn = await app.result(taskId!)
  assert.equal(turn.expected?.[0]?.state, 'verified')
  assert.equal(task().artifacts.length, 1)
  assert.equal(turn.outcome?.state, 'delivered')
})

test('local list parameters serialized once more by a model still pass through Pi question validation', async (t) => {
  const app = await agent(
    t,
    (_, i) =>
      i
        ? { text: '好了' }
        : {
            tool: 'ask_user',
            args: {
              question: '选一个班次',
              fields: JSON.stringify([{ prompt: '哪个时间', choices: ['早', '晚'] }]),
            },
          },
    true,
  )
  const { taskId, turnId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '帮我询问班次。',
  })
  const row = () => app.work.item(taskId!).turns[0]!
  await until(() => row().requests.length || row().status === 'done')
  const q = row().requests[0]!
  assert.deepEqual(q?.fields?.[0]?.choices, ['早', '晚'], JSON.stringify(row().steps))
  app.send({
    kind: 'request.respond',
    taskId: taskId!,
    turnId: turnId!,
    requestId: q.id,
    revision: q.revision,
    answer: [['晚']],
  })
  const turn = await app.result(taskId!)
  assert.equal(turn.steps.length, 1)
  assert.deepEqual(turn.requests[0]?.responses, [['晚']])
})

for (const prose of [false, true])
  test(
    'a concurrent user instruction survives a plain question, without a second prompt or a premature write · ' +
      prose,
    async (t) => {
      const app = await agent(t, (r, i) => {
        if (i === 0)
          return prose
            ? { text: '您想选哪条线？' }
            : { tool: 'ask_user', args: { question: '您想选哪条线？' } }
        if (i === 1) return read
        if (i === 2)
          return { text: JSON.stringify(r.messages).includes('4.7') ? '已查明 4.7 毫米' : '没有找到' }
        return { text: '按答复继续。' }
      })
      const { taskId, turnId } = app.send({ ...seed, roots: [root(app, t)] })
      const item = () => app.work.item(taskId!)
      const q = await until(() => item().turns[0]?.requests.find((r) => r.preparation?.parked))
      assert.equal(q.answer, undefined)
      assert.equal(q.preparation!.history[0]?.user, true)
      assert.match(JSON.stringify(app.calls[0]!.messages), /先单独调用 ask_user/)
      const history = q.preparation!.history[0]!
      const readIndex = item().turns[0]!.steps.findIndex((s) => s.name === 'read_material')
      assert.ok(readIndex >= history.start && readIndex < history.end!)
      const tools = (i: number) => app.calls[i]!.tools?.map((t) => t.function.name) ?? []
      assert.ok(tools(1).includes('read_material'))
      assert.ok(!tools(1).includes('ask_user') && !tools(1).includes('write_document'))
      assert.match(q.preparation!.history[0]!.summary!, /4\.7/)
      assert.equal(item().artifacts.length, 0)
      app.send({
        kind: 'request.respond',
        taskId: taskId!,
        turnId: turnId!,
        requestId: q.id,
        revision: q.revision,
        answer: '三号',
      })
      assert.equal((await app.result(taskId!)).reply, '按答复继续。')
      assert.ok(tools(3).includes('ask_user'))
      assert.equal(app.calls.length, 4)
    },
  )
test('a person can insist that absolutely nothing be done before their reply', async (t) => {
  const app = await agent(t, (_, i) =>
    !i
      ? { tool: 'ask_user', args: { question: '要不要继续？', prepare: '先查所有材料' } }
      : { text: '已收到。' },
  )
  const { taskId, turnId } = app.send({ ...seed, text: '先问我，等待我的答复期间不要先看任何资料。' })
  const q = await until(() => app.work.item(taskId!).turns[0]?.requests[0])
  assert.equal(q.preparation, undefined)
  assert.doesNotMatch(JSON.stringify(app.calls[0]!.messages), /先单独调用 ask_user/)
  assert.equal(app.calls.length, 1)
  app.send({
    kind: 'request.respond',
    taskId: taskId!,
    turnId: turnId!,
    requestId: q.id,
    revision: q.revision,
    answer: '不用',
  })
  await app.result(taskId!)
})

test('a complete decision form can stand alone without a redundant title, an empty call cannot', async (t) => {
  const app = await agent(
    t,
    (_, i) =>
      [
        { tool: 'ask_user', args: {} },
        { tool: 'ask_user', args: { fields: [{ prompt: '请选择裁切纸型', choices: ['A4', 'A3'] }] } },
        { text: '已记下你的选择。' },
      ][i] ?? { text: '结束' },
  )
  const id = app.send({ kind: 'task.start', agentId: 'default', text: '问我选用哪种纸型。' })
  const turn = () => app.work.item(id.taskId!).turns[0]!
  await until(() => turn().requests.length || turn().status === 'done')
  const q = turn().requests[0]!
  assert.equal(turn().steps[0]?.status, 'error')
  assert.equal(q.title, '请确认以下选择')
  assert.equal(q.fields?.[0]?.prompt, '请选择裁切纸型')
  assert.deepEqual(q.fields?.[0]?.choices, ['A4', 'A3'])
  app.send({
    kind: 'request.respond',
    taskId: id.taskId!,
    turnId: id.turnId!,
    requestId: q.id,
    revision: q.revision,
    answer: [['A3']],
  })
  assert.deepEqual((await app.result(id.taskId!)).requests[0]!.responses, [['A3']])
})

test('quantities worked out before a decision stay provisional and never count as part of the answer', async (t) => {
  const a = await agent(
    t,
    (_, i) =>
      [
        { tool: 'ask_user', args: { question: '用红色还是绿色印刷？', prepare: '先算印量。' } },
        { tool: 'calculate', args: { items: [{ label: '本次印量', expression: '15*4', unit: '份' }] } },
        { text: '本次需要六十份。' },
        { text: '绿色印刷六十份。' },
      ][i] ?? { text: '未预期的调用' },
  )
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '先问我用什么颜色，等我答复时先算印量。四组各十五份，旧版已停用。',
  })
  const current = () => a.work.item(taskId!).turns[0]!
  const question = await until(() => current()?.requests.find((q) => q.preparation?.parked))
  assert.equal(current().calculations?.[0]?.duringPreparation, true)
  assert.equal(current().calculations?.[0]?.value, '60')
  assert.equal(question.answer, undefined)
  assert.match(JSON.stringify(a.calls[2]!.messages), /等待期间的试算/)
  a.send({
    kind: 'request.respond',
    taskId: taskId!,
    turnId: turnId!,
    requestId: question.id,
    answer: '绿',
    revision: question.revision,
  })
  const result = await a.result(taskId!)
  assert.equal(result.requests[0]!.answer, '绿')
  assert.equal(result.calculations?.[0]?.duringPreparation, true)
  assert.match(JSON.stringify(a.calls[3]!.messages), /答复未确认草稿/)
  assert.equal(a.calls.length, 4)
})
