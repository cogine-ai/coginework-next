import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxProvider,
  fauxAssistantMessage as answer,
  fauxToolCall as call,
} from '@earendil-works/pi-ai/providers/faux'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { ensureIndex, recallTurns } from '../src/host/search.ts'
import { correctionsOf } from '../src/protocol/revisions.ts'
import { diagnostics } from '../src/host/diagnostics.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { temp, until } from './helpers.ts'

async function setup(t: TestContext) {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  const work = new Work(db, catalogFor(models, 'faux/faux-1'))
  let runtime = await openRuntime(work)
  t.after(async () => runtime.close())
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  async function restart() {
    await runtime.close()
    runtime = await openRuntime(work)
  }
  return { db, faux, work, send, restart }
}

test('one admission across lost replies, queued work, real branch at a settled answer', async (t) => {
  const { db, faux, work, send, restart } = await setup(t)
  let calls = 0
  faux.setResponses([
    () => {
      calls++
      return answer('one')
    },
    () => {
      calls++
      return answer('two')
    },
    (input) => {
      calls++
      const history = JSON.stringify(input.messages)
      return answer(history.includes('one') && !history.includes('two') ? 'branched' : 'wrong context')
    },
  ])
  const cmd = envelope(db.identity, { kind: 'task.start', agentId: 'default', text: 'first' })
  const r = work.dispatch(localOwner, cmd)
  assert.deepEqual(work.dispatch(localOwner, cmd), r)
  const taskId = r.taskId!
  send({ kind: 'task.send', taskId, text: 'second' })
  await until(() => work.item(taskId).task.status === 'done')
  assert.deepEqual(
    work.item(taskId).turns.map((t) => t.reply),
    ['one', 'two'],
  )
  await restart()
  assert.deepEqual(work.dispatch(localOwner, cmd), r)
  const next = send({ kind: 'task.branch', taskId, mode: 'fork', fromTurn: r.turnId }).taskId!
  send({ kind: 'task.send', taskId: next, text: 'another' })
  await until(() => work.item(next).task.status === 'done')
  assert.equal(work.item(next).turns.at(-1)?.reply, 'branched')
  assert.equal(calls, 3)
})

test('a parked question and the answer survive closing Durable', async (t) => {
  const { faux, work, send, restart } = await setup(t)
  faux.setResponses([
    answer([call('ask_user', { question: '选哪一天？' }, { id: 'q1' })], { stopReason: 'toolUse' }),
    (input) => answer(JSON.stringify(input.messages).includes('周二') ? '已选周二' : 'missing'),
  ])
  const r = send({ kind: 'task.start', agentId: 'default', text: '问我' })
  const taskId = r.taskId!,
    turnId = r.turnId!
  await until(() => work.item(taskId).task.status === 'waiting', 'waiting')
  const q = work.item(taskId).turns[0]!.requests[0]!
  await restart()
  const response = {
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    answer: '周二',
    revision: q.revision,
  } as const
  send(response)
  assert.throws(() => send({ ...response, answer: '周五' }), /已/)
  await until(() => work.item(taskId).task.status === 'done', 'answered')
  assert.equal(work.item(taskId).turns[0]!.reply, '已选周二')
  const trace = diagnostics(work.db, taskId, turnId)
  assert.equal(trace.events.filter((e) => e.kind === 'start').length, 1)
  assert.ok(trace.events.some((e) => e.kind === 'joined' && e.resumed))
  assert.equal(trace.events.filter((e) => e.kind === 'waiting').length, 1)
  assert.equal(trace.events.filter((e) => e.kind === 'step' && e.state === 'running').length, 1)
  assert.ok(trace.events.some((e) => e.kind === 'command' && e.action === 'request.respond'))
  assert.ok(trace.events.some((e) => e.kind === 'end' && e.state === 'done'))
  assert.doesNotMatch(JSON.stringify(trace), /周二|周五|问我|选哪一天/)
})

test('correction applies to the live turn even when a provider already started, never the next input', async (t) => {
  const { faux, work, send } = await setup(t)
  const held = Promise.withResolvers<void>()
  let started = false
  faux.setResponses([
    async () => {
      started = true
      await held.promise
      return answer('early')
    },
    (input) => answer(JSON.stringify(input.messages).includes('华北') ? 'corrected' : 'stale'),
    (input) => answer(JSON.stringify(input.messages).includes('华北') ? 'leaked' : 'new turn'),
  ])
  const { taskId, turnId } = send({ kind: 'task.start', agentId: 'default', text: '统计订单' }) as {
    taskId: string
    turnId: string
  }
  await until(() => started)
  send({ kind: 'run.revise', taskId, turnId, revision: 0, text: '只看华北' })
  held.resolve()
  await until(() => work.item(taskId).task.status === 'done')
  assert.equal(work.item(taskId).turns[0]!.reply, 'corrected')
  assert.equal(work.item(taskId).turns[0]!.correction?.state, 'applied')
  send({ kind: 'task.send', taskId, text: '下一份' })
  await until(() => work.item(taskId).task.status === 'done')
  assert.equal(work.item(taskId).turns[1]!.reply, 'new turn')
})

test('abort a sleeping tool without losing queued work; old answer cannot wake next turn', async (t) => {
  const { faux, work, send } = await setup(t)
  faux.setResponses([
    answer([call('ask_user', { question: '确定？' }, { id: 'q' })], { stopReason: 'toolUse' }),
    answer('second only'),
  ])
  const { taskId, turnId } = send({ kind: 'task.start', agentId: 'default', text: 'A' }) as {
    taskId: string
    turnId: string
  }
  await until(() => work.item(taskId).task.status === 'waiting')
  const request = work.item(taskId).turns[0]!.requests[0]!
  const queue = send({ kind: 'task.send', taskId, text: 'B', whenBusy: 'queue' })
  send({ kind: 'run.stop', taskId, turnId })
  await until(() => work.item(taskId).task.status === 'stopped', 'abort')
  assert.equal(work.item(taskId).turns[1]!.status, 'queued')
  send({ kind: 'queue.send', taskId, turnId: queue.turnId! })
  assert.throws(() =>
    send({
      kind: 'request.respond',
      taskId,
      turnId,
      requestId: request.id,
      revision: 0,
      answer: 'yes',
    }),
  )
  await until(() => work.item(taskId).task.status === 'done')
  assert.equal(work.item(taskId).turns[1]!.reply, 'second only')
})

test('retry keeps a single user message in the UI and model transcript', async (t) => {
  const { faux, work, send } = await setup(t)
  faux.setResponses([
    answer('', { stopReason: 'error', errorMessage: 'bad credential' }),
    (input) => answer(String(input.messages.filter((m) => m.role === 'user').length)),
  ])
  const { taskId, turnId } = send({ kind: 'task.start', agentId: 'default', text: 'A' }) as {
    taskId: string
    turnId: string
  }
  await until(() => work.item(taskId).task.status === 'failed', 'initial failure')
  send({ kind: 'run.retry', taskId, turnId })
  await until(() => work.item(taskId).task.status === 'done', 'continued')
  const turns = work.item(taskId).turns
  assert.equal(turns.length, 1)
  assert.equal(turns[0]!.reply, '1')
})

test('editing an old message branches before the original answer, including the first user message', async (t) => {
  const { db, work, send, faux } = await setup(t)
  const seen: string[] = []
  faux.setResponses(
    ['context-only', 'old-answer', 'future-data', 'new-answer', 'fresh-answer'].map(
      (reply) => (input) => {
        seen.push(JSON.stringify(input.messages))
        return answer(reply)
      },
    ),
  )
  const first = send({ kind: 'task.start', agentId: 'default', text: 'first' })
  const taskId = first.taskId!
  await until(() => !work.item(taskId).task.active)
  const next = send({ kind: 'task.send', taskId, text: 'wrong' })
  await until(() => !work.item(taskId).task.active)
  send({ kind: 'task.send', taskId, text: 'follow-up' })
  await until(() => !work.item(taskId).task.active)
  const edit = { kind: 'task.rerun', taskId, turnId: next.turnId!, text: 'corrected' } as const
  assert.throws(() => send({ ...edit, model: 'not-found' }), /当前不可用/)
  assert.equal(db.list('tasks').length, 1)
  const cmd = envelope(db.identity, edit)
  const receipt = work.dispatch(localOwner, cmd)
  assert.deepEqual(work.dispatch(localOwner, cmd), receipt)
  await until(() => !work.item(receipt.taskId!).task.active)
  const fresh = send({ ...edit, turnId: first.turnId!, text: 'first edit' })
  await until(() => !work.item(fresh.taskId!).task.active)
  assert.equal(work.item(taskId).turns.length, 3)
  assert.deepEqual(
    work.item(receipt.taskId!).turns.map((t) => t.reply),
    ['context-only', 'new-answer'],
  )
  assert.equal(work.item(fresh.taskId!).turns.length, 1)
  assert.match(seen[3]!, /context-only/)
  assert.match(seen[3]!, /corrected/)
  assert.doesNotMatch(seen[3]!, /wrong|old-answer|follow-up|future-data/)
  assert.doesNotMatch(seen[4]!, /context-only|wrong|old-answer|future-data/)
})

test('bounded goal continuation depends on reported evidence and never self-accepts', async (t) => {
  const { work, send, faux } = await setup(t)
  const report = (id: string, result: string, evidence: string, next: string) =>
    answer([call('report_progress', { result, evidence, next }, { id })], { stopReason: 'toolUse' })
  faux.setResponses([
    answer('准备好了'),
    report('g1', 'more', '已找到三条原单', '复核三条金额'),
    answer('第一步完成'),
    report('g2', 'ready', '三条金额已核对', ''),
    answer('请验收'),
  ])
  const taskId = send({ kind: 'task.start', agentId: 'default', text: '准备资料' }).taskId!
  await until(() => !work.item(taskId).task.active)
  const first = send({
    kind: 'goal.set',
    taskId,
    text: '复核原单',
    target: '金额正确',
    limit: 4,
    automatic: true,
  })
  await until(() => !work.item(taskId).task.active)
  const { task, turns } = work.item(taskId)
  assert.equal(turns.length, 3)
  assert.equal(task.goal?.state, 'review')
  assert.equal(task.goal?.attempts, 2)
  assert.equal(task.goal?.progress?.evidence, '三条金额已核对')
  const close = {
    kind: 'goal.close',
    taskId,
    goalId: first.entityId!,
    revision: first.revision!,
    verdict: 'accept',
    evidence: '我已复核',
  } as const
  assert.throws(() => send(close), /新进展/)
  send({ ...close, revision: task.goal!.revision })
  assert.equal(work.item(taskId).task.goal?.state, 'met')
})
test('portable projects and explicit shortcuts bypass providers without replacing the selected model', async (t) => {
  const { work, db, send, faux } = await setup(t)
  let calls = 0
  faux.setResponses([
    () => {
      calls++
      return answer('继续对话')
    },
  ])
  const taskId = send({ kind: 'task.start', agentId: 'default', text: '/海报 工作周报' }).taskId!
  await until(() => work.item(taskId).task.status === 'done')
  const page = work.item(taskId)
  assert.equal(page.task.model, 'faux/faux-1')
  assert.equal(page.turns[0]?.model, 'workbench')
  const artifact = page.artifacts[0]!
  const reopened = send({
    kind: 'task.start',
    agentId: 'default',
    files: [artifact.editions[0]!.resource.id],
    text: '',
  }).taskId!
  await until(() => work.item(reopened).task.status === 'done')
  assert.equal(work.item(reopened).artifacts[0]!.kind, 'design')
  const schedule = send({
    kind: 'schedule.save',
    name: '提醒',
    agentId: 'default',
    revision: 0,
    cron: '30 10 * * *',
    timezone: 'UTC',
    text: '/提醒 打开周报',
    model: 'faux/faux-1',
    enabled: true,
  }).entityId!
  work.tick(db.require('schedules', schedule).next!)
  const note = db.require('schedules', schedule).last!.taskId!
  await until(() => work.item(note).task.status === 'done')
  assert.match(work.item(note).turns[0]!.reply, /打开周报/)
  assert.equal(calls, 0)
  send({ kind: 'task.send', taskId, text: '这个标题如何？' })
  await until(() => work.item(taskId).task.status === 'done')
  assert.equal(work.item(taskId).turns.at(-1)!.reply, '继续对话')
  assert.equal(calls, 1)
})
test('a one-shot conversational reminder parks for review, survives restart and dispatches locally once', async (t) => {
  const { work, db, send, faux, restart } = await setup(t)
  const when = Date.now() + 100000
  const run_at = new Date(when).toISOString()
  const once = { name: '提交报表', prompt: '检查附件', run_at, mode: 'reminder' }
  faux.setResponses([
    answer([call('plan_once', once, { id: 'once' })], { stopReason: 'toolUse' }),
    answer('完成'),
  ])
  const r = send({ kind: 'task.start', agentId: 'default', text: '请提醒我提交报表' })
  const taskId = r.taskId!
  const pending = await until(() => work.item(taskId).turns[0]!.requests[0])
  assert.equal(db.list('schedules').length, 0)
  assert.ok(pending.detail.includes(run_at) && pending.detail.includes('检查附件'))
  await restart()
  send({
    kind: 'request.respond',
    taskId,
    turnId: r.turnId!,
    revision: pending.revision,
    requestId: pending.id,
    answer: '允许一次',
  })
  await until(() => work.item(taskId).task.status === 'done')
  const rows = db.list('schedules')
  assert.equal(rows.length, 1)
  assert.equal(rows[0]!.next, when)
  assert.equal(work.tick(when), 1)
  assert.equal(work.tick(when + 1), 0)
  const delivered = db.list('schedules')[0]!.last!.taskId!
  await until(() => work.item(delivered).task.status === 'done')
  const reminder = work.item(delivered).turns[0]!
  assert.equal(reminder.model, 'workbench')
  assert.match(reminder.reply, /检查附件/)
})
test('rejected, stale and cross-assistant learning do not leak; a reusable method is explicitly selected', async (t) => {
  const { work, db, faux, send } = await setup(t)
  const pref = () =>
    answer([call('remember_preference', { preference: '费用单保留两位' }, { id: 'p' })], {
      stopReason: 'toolUse',
    })
  const recipe = {
    name: '月末检查',
    description: '确认应收款',
    instructions: '查找逾期订单并逐单核对税额。',
  }
  faux.setResponses([
    pref(),
    answer('已拒绝'),
    pref(),
    answer('已结束'),
    answer([call('save_method', recipe, { id: 'm' })], { stopReason: 'toolUse' }),
    answer('已保存'),
    (req) => answer(JSON.stringify(req).includes('偏好只在甲助手内') ? '甲' : '乙'),
    (req) => answer(String(JSON.stringify(req)).includes('逐单核对') ? '使用方法' : '普通任务'),
    (req) => answer(String(JSON.stringify(req)).includes('逐单核对') ? '使用方法' : '普通任务'),
  ])
  async function propose(text: string) {
    const r = send({ kind: 'task.start', agentId: 'default', text })
    const taskId = r.taskId!
    const q = await until(() => work.item(taskId).turns[0]!.requests[0])
    return async (answer: string) => {
      send({
        kind: 'request.respond',
        taskId,
        turnId: r.turnId!,
        requestId: q.id,
        revision: q.revision,
        answer,
      })
      await until(() => work.item(taskId).task.status === 'done')
    }
  }
  const rejected = await propose('以后请记住费用单两位')
  await rejected('拒绝')
  assert.equal(db.require('agents', 'default').memory, '')
  const approved = await propose('以后请记住费用单两位')
  const saved = send({
    kind: 'agent.save',
    agentId: 'default',
    revision: 1,
    name: '甲',
    memory: '偏好只在甲助手内',
    color: 'iris',
    instructions: '负责记录',
  })
  await approved('允许一次')
  assert.equal(db.require('agents', 'default').memory, '偏好只在甲助手内')
  assert.equal(db.require('agents', 'default').revision, saved.revision)
  const creating = await propose('请把检查流程保存为方法')
  await creating('允许一次')
  const methods = db.list('methods')
  assert.equal(methods.length, 1)
  const other = send({
    kind: 'agent.save',
    revision: 0,
    name: '乙',
    memory: '',
    color: 'pine',
    instructions: '另一个助手',
  }).entityId!
  const run = async (agentId: string, methodId?: string) => {
    const r = send({ kind: 'task.start', agentId, methodId, text: '一项工作' })
    await until(() => work.item(r.taskId!).task.status === 'done')
    return work.item(r.taskId!).turns[0]!
  }
  const outsider = await run(other)
  assert.equal(outsider.reply, '乙')
  assert.throws(
    () =>
      send({
        kind: 'agent.preference',
        agentId: 'default',
        taskId: outsider.taskId,
        turnId: outsider.id,
        preference: '偏好',
        revision: 2,
      }),
    /只能从/,
  )
  assert.equal((await run('default')).reply, '普通任务')
  assert.equal((await run('default', methods[0]!.id)).reply, '使用方法')
})
test('assistant changes keep precise ownership, stale requests fail, approvals can survive a restart', async (t) => {
  const { db, work, send, faux, restart } = await setup(t)
  const profile = {
    kind: 'agent.save',
    name: '校对',
    instructions: '检查公文',
    color: 'clay',
    memory: '称呼客户为老师',
    model: 'faux/faux-1',
    revision: 0,
  } as const
  const left = send(profile).entityId!
  const right = send({ ...profile, instructions: '核对报销' }).entityId!
  const propose = (name: string, revision: number) =>
    answer(
      [
        call('save_assistant', {
          agentId: right,
          revision,
          name,
          instructions: '核对报销并查找重复项目',
        }),
      ],
      { stopReason: 'toolUse' },
    )
  faux.setResponses([
    propose('测试', 1),
    answer('拒绝。'),
    propose('过时', 1),
    answer('冲突。'),
    propose('报销校对', 2),
    answer('完成。'),
  ])
  async function request() {
    const r = send({ kind: 'task.start', agentId: 'default', text: '将校对助手改为报销校对' })
    const taskId = r.taskId!
    const q = await until(() => work.item(taskId).turns[0]?.requests[0])
    assert.ok(q.detail.includes(right.slice(-8)))
    assert.ok(!q.detail.includes(profile.memory))
    assert.equal(work.item(taskId).task.agentId, 'default')
    return async (answer: string) => {
      const cmd = envelope(db.identity, {
        kind: 'request.respond',
        answer,
        taskId,
        turnId: r.turnId!,
        requestId: q.id,
        revision: q.revision,
      })
      assert.deepEqual(work.dispatch(localOwner, cmd), work.dispatch(localOwner, cmd))
      await until(() => work.item(taskId).task.status === 'done')
      return work.item(taskId).turns[0]!
    }
  }
  const denied = await (await request())('拒绝')
  assert.equal(denied.assistants, undefined)
  assert.equal(db.require('agents', right).revision, 1)
  const stale = await request()
  send({ ...profile, agentId: right, revision: 1, instructions: '手工校正' })
  await stale('允许一次')
  assert.equal(db.require('agents', right).instructions, '手工校正')
  const confirm = await request()
  await restart()
  const changed = await confirm('允许一次')
  const target = db.require('agents', right)
  assert.equal(target.name, '报销校对', JSON.stringify(changed.steps))
  assert.equal(target.revision, 3)
  assert.equal(target.memory, profile.memory)
  assert.equal(target.model, profile.model)
  assert.equal(target.color, profile.color)
  assert.equal(db.require('agents', left).name, '校对')
  assert.deepEqual(changed.assistants, [{ id: right, name: '报销校对', revision: 3, created: false }])
  assert.equal(db.list('profiles').length, 2)
  assert.equal(
    db.list('profiles').find((p) => p.revision === 3 && p.source?.turnId === changed.id)?.before
      .instructions,
    '手工校正',
  )
})

test('one structured answer survives restart and rejects stale, incomplete and contradictory alternatives', async (t) => {
  const { faux, work, send, restart } = await setup(t)
  const fields = [
    { prompt: '时间范围', choices: ['本月', '上月'], multiple: false },
    { prompt: '重点', choices: ['退货', '折扣', '退货'], multiple: true },
  ]
  faux.setResponses([
    answer([call('ask_user', { question: '这期简报怎么做？', fields }, { id: 'multi' })], {
      stopReason: 'toolUse',
    }),
    (input) =>
      answer(JSON.stringify(input.messages).includes('退货、折扣、赠品') ? '已确认' : '回答丢失'),
  ])
  const { taskId, turnId } = send({ kind: 'task.start', agentId: 'default', text: '先确认两个口径' })
  await until(() => work.item(taskId!).task.status === 'waiting')
  await restart()
  const q = work.item(taskId!).turns[0]!.requests[0]!
  assert.match(q.detail, /本月 \/ 上月/)
  assert.deepEqual(q.fields?.[1]?.choices, ['退货', '折扣'])
  const respond = (answer: string[][]) =>
    send({
      kind: 'request.respond',
      taskId: taskId!,
      turnId: turnId!,
      requestId: q.id,
      revision: q.revision,
      answer,
    })
  assert.throws(() => respond([['本月']]), /逐项/)
  assert.throws(() => respond([['本月', '上月'], ['退货']]), /第 1 项/)
  assert.throws(() => respond([['本月'], ['退货', '退货']]), /第 2 项/)
  assert.equal(work.item(taskId!).task.status, 'waiting')
  respond([['本月'], ['退货', '折扣', '赠品']])
  assert.throws(() => respond([['上月'], ['退货']]), /已/)
  await until(() => work.item(taskId!).task.status === 'done')
  assert.equal(work.item(taskId!).turns[0]!.reply, '已确认')
})

test('two amendments accepted during a generation reach the next request in order, once, and stay in this turn', async (t) => {
  const { db, faux, work, send } = await setup(t)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let observed = ''
  faux.setResponses([
    async () => {
      started.resolve()
      await release.promise
      return answer('初稿')
    },
    (input) => {
      observed = JSON.stringify(input.messages)
      return answer('更新稿')
    },
    (input) => answer(/华东样本|扣除退款/.test(JSON.stringify(input.messages)) ? 'leaked' : '独立问题'),
  ])
  const r = send({ kind: 'task.start', agentId: 'default', text: '汇总本周情况' })
  const taskId = r.taskId!,
    turnId = r.turnId!
  await started.promise
  const update = envelope(db.identity, {
    kind: 'run.revise',
    taskId,
    turnId,
    revision: 0,
    text: '只看华东样本',
  })
  try {
    const saved = work.dispatch(localOwner, update)
    assert.throws(
      () => send({ kind: 'run.revise', taskId, turnId, revision: 0, text: '过期选择' }),
      /其他设备/,
    )
    send({ kind: 'run.revise', taskId, turnId, revision: 1, text: '还要扣除退款' })
    assert.deepEqual(work.dispatch(localOwner, update), saved)
  } finally {
    release.resolve()
  }
  await until(() => work.item(taskId).task.status === 'done')
  assert.match(observed, /只看华东样本.*还要扣除退款/)
  assert.equal(observed.split('华东样本').length, 2)
  assert.doesNotMatch(observed, /过期选择/)
  assert.deepEqual(
    correctionsOf(work.item(taskId).turns[0]!).map((c) => c.state),
    ['applied', 'applied'],
  )
  assert.equal(recallTurns(db, taskId, '华东样本')[0]?.id, turnId)
  ensureIndex(db.sql, true)
  assert.equal(recallTurns(db, taskId, '华东样本')[0]?.id, turnId)
  assert.equal(recallTurns(db, taskId, '扣除退款')[0]?.id, turnId)
  assert.equal(recallTurns(db, taskId, '过期选择').length, 0)
  const copy = send({ kind: 'task.branch', taskId, mode: 'fork', fromTurn: turnId }).taskId!
  assert.deepEqual(
    correctionsOf(work.item(copy).turns[0]!).map((c) => c.text),
    ['只看华东样本', '还要扣除退款'],
  )
  send({ kind: 'task.send', taskId, text: '另一个问题' })
  await until(() => work.item(taskId).task.status === 'done')
  assert.equal(work.item(taskId).turns.at(-1)!.reply, '独立问题')
})
