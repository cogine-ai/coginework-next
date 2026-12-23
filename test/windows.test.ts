import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { until } from './helpers.ts'
import type { WindowRequest, WindowSnapshot } from '../src/protocol/window.ts'

function snapshot(body = '未选择'): WindowSnapshot {
  return {
    title: '器材架',
    body,
    document: 'room',
    controls: [{ id: '1', role: 'button', label: '预览绿箱' }],
  }
}
async function example(t: TestContext, stale = false) {
  const actions: WindowRequest[] = []
  const a = await agent(t, (req, i) => {
    if (!i) return { tool: 'inspect_window', args: {} }
    if (i === 1) return { tool: 'act_on_window', args: { control: '1', action: 'click' } }
    if (i === 2 && !stale) return { tool: 'handoff_window', args: { reason: '请人工完成编号核对' } }
    return {
      text: JSON.stringify(req.messages).includes('人工核实') ? '看到了人工核实' : '没有有效回读',
    }
  })
  const hub = a.work.windows
  const { lease } = hub.attach('browser', '本地器材查询')
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '预览绿箱，然后交给我核对编号。',
    windowId: lease,
  }).taskId!
  const item = () => a.work.item(taskId)
  const answer = () => {
    const turn = item().turns[0]!
    const q = turn.requests.find((q) => !q.answer)!
    a.send({
      kind: 'request.respond',
      taskId,
      turnId: turn.id,
      requestId: q.id,
      revision: q.revision,
      answer: '允许一次',
    })
  }
  async function respond(result: WindowSnapshot, changed = false) {
    const action = await hub.poll(lease)
    assert(action)
    actions.push(action)
    hub.resolve(
      lease,
      action.id,
      changed ? { state: 'changed', snapshot: result } : { state: 'ok', snapshot: result },
    )
  }
  await respond(snapshot())
  await until(() => item().task.status === 'waiting')
  assert.equal(actions.length, 1)
  const confirmation = item().turns[0]!.requests[0]!
  assert.match(confirmation.detail, /预览绿箱/)
  assert.doesNotMatch(confirmation.detail, /界面版本|[0-9a-f]{16}/)
  assert.match(confirmation.windowRevision ?? '', /^[0-9a-f]{64}$/)
  answer()
  await respond(snapshot(stale ? '内容已变化' : '已选绿箱'), stale)
  assert.equal(actions[1]?.before?.body, '未选择')
  return { ...a, hub, lease, actions, taskId, item, answer, respond }
}
test('only the selected window can be operated, with human approval, readback and handoff', async (t) => {
  const a = await example(t)
  await a.respond(snapshot('已选绿箱'))
  await until(() => a.item().task.status === 'waiting')
  assert.equal(a.hub.info(a.lease).paused, true)
  assert.match(a.item().turns[0]!.requests[1]!.detail, /人工完成编号核对/)
  a.answer()
  await a.respond(snapshot('人工核实 37'))
  const done = await a.result(a.taskId)
  assert.deepEqual(
    a.actions.map((x) => x.action),
    ['inspect', 'click', 'focus', 'inspect'],
  )
  assert.equal(done.reply, '看到了人工核实')
  assert.equal(done.actions?.[0]?.state, 'confirmed')
  assert.equal(done.steps.filter((s) => s.reading).length, 3)
  assert.match(done.steps[1]!.summary, /已选绿箱/)
  a.hub.release(a.lease)
  assert.throws(() => a.hub.info(a.lease))
})
test('an intervening document change refuses the approved click', async (t) => {
  const a = await example(t, true)
  const turn = await a.result(a.taskId)
  assert.equal(turn.actions?.[0]?.state, 'rejected')
  assert.equal(a.item().task.status, 'not_applied')
})
test('a detached window cannot serve an old request after reconnect or restart', async (t) => {
  const a = await agent(t, () => ({ text: '未调用' }))
  const { lease } = a.work.windows.attach('desktop', '独立桌面窗口')
  await a.restart()
  assert.throws(
    () => a.send({ kind: 'task.start', text: '读取窗口', agentId: 'default', windowId: lease }),
    /连接|窗口/,
  )
  const id = a.send({ kind: 'task.start', text: '普通任务', agentId: 'default' }).taskId!
  await a.result(id)
  assert.equal(
    a.calls[0]?.tools?.some((v) => v.function.name === 'inspect_window'),
    false,
  )
})

test('a window grant is exclusive to one turn, never inheritable by replay after owner disconnects', async (t) => {
  const a = await agent(t, (_, i) =>
    !i ? { tool: 'ask_user', args: { question: '哪一行？' } } : { text: '不应自动重试' },
  )
  const { lease } = a.work.windows.attach('browser', '仅此标签')
  const cmd = { kind: 'task.start' as const, agentId: 'default', text: '查看已选窗口', windowId: lease }
  const { taskId, turnId } = a.send(cmd)
  await until(() => a.work.item(taskId!).task.status === 'waiting')
  assert.throws(() => a.send(cmd), /窗口/)
  await a.restart()
  await until(() => !a.work.item(taskId!).task.active)
  const item = a.work.item(taskId!)
  assert.equal(item.task.status, 'stopped')
  assert.match(item.turns[0]!.error!, /窗口/)
  assert.throws(
    () => a.send({ kind: 'run.retry', taskId: taskId!, turnId: turnId!, attempt: 1 }),
    /窗口/,
  )
  assert.equal(a.calls.length, 1)
})

for (const mode of ['normalized', 'missing', 'other field', 'no visible change', 'exact'] as const)
  test(
    'window receipts are bound to the approved control and its actual value · ' + mode,
    async (t) => {
      const click = mode === 'no visible change'
      const act = {
        tool: 'act_on_window',
        args: click
          ? { action: 'click', control: '7' }
          : { action: 'fill', control: '7', text: 'sd36' },
      }
      const a = await agent(t, (_req, i) =>
        i === 0
          ? { tool: 'inspect_window', args: { query: '器皿' } }
          : i === 1 || (i === 2 && mode !== 'exact')
            ? act
            : { text: '完成。' },
      )
      const hub = a.work.windows
      const { lease } = hub.attach('browser', '修复登记')
      const taskId = a.send({
        kind: 'task.start',
        text: '请登记器皿',
        agentId: 'default',
        windowId: lease,
      }).taskId!
      const initial: WindowSnapshot = {
        document: '5',
        title: '台账',
        body: '修复中',
        controls: [{ id: '7', label: '器皿', role: click ? 'button' : 'field' }],
      }
      const request = await hub.poll(lease)
      assert.ok(request?.action === 'inspect' && request.query === '器皿')
      hub.resolve(lease, request.id, { state: 'ok', snapshot: initial })
      const approval = await until(() => a.work.item(taskId).turns.at(-1)?.requests[0])
      a.send({
        kind: 'request.respond',
        taskId,
        turnId: a.work.item(taskId).turns[0]!.id,
        requestId: approval.id,
        revision: approval.revision,
        answer: '允许一次',
      })
      const action = await hub.poll(lease)
      assert.equal(action?.action, click ? 'click' : 'fill')
      const snapshot = structuredClone(initial)
      if (mode === 'missing') snapshot.controls = []
      else if (!click) {
        const value = mode === 'normalized' ? 'SD36' : 'sd36'
        snapshot.controls[0]!.value = value
        snapshot.readback = {
          control: mode === 'other field' ? '3' : '7',
          label: '器皿',
          status: 'matched',
          value,
        }
      }
      hub.resolve(lease, action!.id, { state: 'ok', snapshot })
      const result = await a.result(taskId)
      assert.equal(result.requests.length, 1)
      assert.equal(result.actions?.length, 1)
      assert.equal(
        result.actions?.[0]?.readback?.status,
        mode === 'exact' ? 'matched' : mode === 'normalized' ? 'different' : 'pending',
      )
      assert.equal(result.actions?.[0]?.state, mode === 'exact' ? 'confirmed' : 'unknown')
      if (mode !== 'exact') {
        assert.equal(a.work.item(taskId).task.status, 'unconfirmed')
        assert.match(JSON.stringify(a.calls[2]?.messages), /勿重复操作/)
        assert.match(result.steps.at(-1)?.summary ?? '', /核对|回执/)
      }
      assert.equal(hub.info(lease).call, undefined)
      hub.release(lease)
    },
  )
