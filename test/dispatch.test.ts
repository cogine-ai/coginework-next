import test, { type TestContext } from 'node:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { temp, until } from './helpers.ts'
import { activity } from '../src/host/activity.ts'
import { actionNotice } from '../src/protocol/outcome.ts'
import { taskNotifications } from '../web/state/notifications.ts'

async function queue(
  t: TestContext,
  mode: string,
  worker: string,
  extra = {},
  retry: boolean | 'read' | 'other' | 'stale' | 'refresh' = false,
) {
  const log = join(temp(t), 'history')
  const versions = new Map<string, string>()
  const a = await agent(t, (request, i) => {
    if (i > 1 && !(retry && i === 2) && !(retry === 'refresh' && i <= 4))
      return { text: request.messages.findLast((m) => m.role === 'tool')?.content ?? '无回执' }
    const tool =
      i === 0 ||
      (i === 2 && (retry === 'read' || retry === 'other')) ||
      (retry === 'refresh' && i % 2 === 0)
        ? 'inspect'
        : 'assign'
    const parameters =
      tool === 'inspect'
        ? i === 2 && retry === 'other'
          ? '{"job":"another"}'
          : '{}'
        : JSON.stringify({ revision: i >= 2 && retry !== 'stale' ? 8 : 7, worker })
    return {
      tool: 'mcp_call',
      args: { server: 'build', tool, version: versions.get(tool), parameters },
    }
  })
  await a.runtime.manageExtensions({
    kind: 'connector',
    revision: a.runtime.extensionView.revision,
    config: {
      id: 'build',
      description: '构建调度',
      transport: 'stdio',
      command: process.execPath,
      args: [resolve('test/fixtures/dispatch.mjs'), log, mode],
      allow: ['inspect', 'assign'],
      readOnly: ['inspect'],
      enabled: true,
      ...extra,
    },
  })
  const list = await a.runtime.manageExtensions({ kind: 'list', id: 'build' })
  for (const entry of list.tools!) versions.set(entry.name, entry.version)
  const start = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '把构建派给可用且资源足够的节点',
  })
  const taskId = start.taskId!,
    turnId = start.turnId!
  const item = () => a.work.item(taskId)
  await until(() => item().task.status !== 'running')
  const q = item().turns[0]!.requests[0]
  const allow = (question = q) =>
    a.send({
      kind: 'request.respond',
      taskId,
      turnId,
      attempt: 1,
      requestId: question!.id,
      revision: question!.revision,
      answer: '允许一次',
    })
  return {
    ...a,
    taskId,
    turnId,
    item,
    q,
    allow,
    actions: () =>
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s).name),
  }
}

test('no second approval or second dispatch for an uncertain write with a changed revision', async (t) => {
  const a = await queue(t, 'unknown', 'west', {}, true)
  a.allow()
  await until(() => a.item().task.status !== 'running')
  const turn = a.item().turns[0]!
  assert.equal(turn.requests.length, 1)
  assert.equal(turn.actions?.[0]?.state, 'unknown')
  assert.match(turn.reply, /待核对|先.*核对/)
  assert.deepEqual(a.actions(), ['inspect', 'assign'])
})

for (const flag of ['error', 'info', 'nested'])
  test('a definitive refusal stays a refusal regardless of MCP isError: ' + flag, async (t) => {
    const a = await queue(t, flag, 'west')
    a.allow()
    const turn = await a.result(a.taskId)
    assert.equal(a.item().effects.length, 0)
    assert.equal(turn.actions?.[0]?.state, 'rejected')
    assert.equal(a.item().task.status, 'not_applied')
    assert.match(turn.reply, /构建队列已冻结/)
    assert.match(turn.reply, /未执行/)
    assert.deepEqual(a.actions(), ['inspect', 'assign'])
  })

for (const flag of [
  'lost',
  'ambiguous',
  'unknown',
  'malformed',
  'pending',
  'error-object',
  'conflicting',
])
  test('an uncertain handoff requires confirmation even after the answer: ' + flag, async (t) => {
    const a = await queue(t, flag, 'west')
    const changes = taskNotifications()
    const home = () => ({ tasks: [a.item().task], activity: activity(a.db) })
    changes(home())
    a.allow()
    const turn = await a.result(a.taskId)
    const accepted = flag === 'pending'
    assert.equal(turn.actions?.[0]?.state, accepted ? 'queued' : 'unknown')
    assert.equal(a.item().task.status, accepted ? 'pending' : 'unconfirmed')
    assert.equal(activity(a.db).rows[0]?.kind, accepted ? 'pending' : 'reconcile')
    assert.equal(changes(home())[0]?.title, accepted ? '外部服务排队中' : '外部操作待核对')
    assert.equal(a.item().effects[0]?.id, turn.actions[0]!.id)
    assert.match(turn.reply, accepted ? /排队|queued/i : /核对|查证/)
    await a.restart()
    a.send({
      kind: 'effect.resolve',
      taskId: a.taskId,
      turnId: turn.id,
      effectId: turn.actions[0]!.id,
      outcome: 'confirmed',
      evidence: '已查到构建流水 214',
    })
    assert.equal(a.item().turns[0]!.actions?.[0]?.state, 'confirmed')
    assert.equal(a.item().turns[0]!.actions?.[0]?.manual, true)
    assert.equal(a.item().task.status, 'done')
    assert.equal(activity(a.db).total, 0)
    assert.deepEqual(a.actions(), ['inspect', 'assign'])
  })

const available = {
  read: 'inspect',
  select: { rows: 'workers', key: 'id', argument: 'worker' },
}
const checks = [
  {
    tool: 'assign',
    label: '修订号',
    left: { argument: 'revision' },
    op: 'eq',
    right: { read: 'inspect', field: 'job.revision' },
  },
  {
    tool: 'assign',
    label: '节点就绪',
    left: { ...available, field: 'ready' },
    op: 'eq',
    right: { value: true },
  },
  {
    tool: 'assign',
    label: '可用显存',
    left: { ...available, field: 'freeGiB' },
    op: 'gte',
    right: { read: 'inspect', field: 'job.requiredGiB' },
    unit: 'GiB',
  },
]

const withConfirmation = [
  ...checks,
  {
    tool: 'assign',
    label: '派发节点',
    after: true,
    left: { read: 'inspect', field: 'job.worker' },
    op: 'eq',
    right: { argument: 'worker' },
  },
]
test('a conflict can be resolved by a fresh check and a new consent for the revised request', async (t) => {
  const a = await queue(t, 'once', 'west', { checks: withConfirmation }, 'refresh')
  a.allow()
  await until(() => a.item().task.status !== 'running')
  const fresh = a.item().turns[0]!.requests[1]!
  assert.match(fresh.detail, /修订号 8/)
  assert.notDeepEqual(a.q!.verification?.sourceIds, fresh.verification?.sourceIds)
  assert.deepEqual(a.actions(), ['inspect', 'assign', 'inspect'])
  a.allow(fresh)
  const turn = await a.result(a.taskId)
  assert.deepEqual(a.actions(), ['inspect', 'assign', 'inspect', 'assign', 'inspect'])
  assert.deepEqual(
    turn.actions?.map((action) => action.state),
    ['rejected', 'confirmed'],
  )
  assert.equal(a.item().task.status, 'done')
  assert.equal(actionNotice(turn), undefined)
})

test('a revision conflict consumes the old observation before a second authorization', async (t) => {
  const a = await queue(t, 'conflict', 'west', { checks }, 'stale')
  a.allow()
  await until(() => a.item().task.status !== 'running')
  const turn = a.item().turns[0]!
  assert.equal(turn.requests.length, 1)
  assert.equal(turn.actions?.[0]?.state, 'rejected')
  assert.match(turn.reply, /重新查询/)
  assert.deepEqual(a.actions(), ['inspect', 'assign'])
})
for (const mode of ['plain', 'disconnect', 'diverged'])
  test('readback separates the observed target from the operation receipt: ' + mode, async (t) => {
    const a = await queue(t, mode, 'west', { checks: withConfirmation }, 'read')
    assert.match(a.q!.detail, /派发节点.*inspect/)
    a.allow()
    const turn = await a.result(a.taskId)
    assert.deepEqual(a.actions(), ['inspect', 'assign', 'inspect'])
    const receipt = turn.actions?.[0]
    assert.equal(receipt?.readback?.status, mode === 'diverged' ? 'different' : 'matched')
    assert.equal(receipt?.readback?.sourceId, turn.sources?.at(-1)?.id)
    assert.equal(receipt?.received, mode !== 'disconnect')
    if (mode === 'disconnect') assert.match(turn.reply, /无法证明.*本次提交/)
    assert.equal(receipt?.state, mode === 'plain' ? 'confirmed' : 'unknown')
    assert.equal(a.item().task.status, mode === 'plain' ? 'done' : 'unconfirmed')
  })

test('an unrelated query cannot verify a previous write or justify repeating it', async (t) => {
  const a = await queue(t, 'plain', 'west', { checks: withConfirmation }, 'other')
  a.allow()
  const turn = await a.result(a.taskId)
  const receipt = turn.actions?.[0]
  assert.equal(receipt?.readback?.status, 'pending')
  assert.equal(receipt?.received, true)
  assert.equal(receipt?.state, 'unknown')
  assert.equal(a.item().task.status, 'unconfirmed')
})

test('the host checks a candidate against the original result before even asking permission', async (t) => {
  const a = await queue(t, 'plain', 'east', { checks })
  assert.equal(a.q, undefined)
  const turn = await a.result(a.taskId)
  assert.match(turn.reply, /可用显存.*24.*32.*差 8 GiB/)
  assert.equal(turn.steps[1]!.status, 'error')
  assert.deepEqual(a.actions(), ['inspect'])
  assert.equal(turn.actions, undefined)
})

test('only the matching worker is approved, with its facts visible across a restart', async (t) => {
  const a = await queue(t, 'plain', 'west', { checks })
  assert.match(a.q!.detail, /可用显存 48 GiB，要求至少 32 GiB/)
  assert.match(a.q!.detail, /修订号 7/)
  assert.match(a.q!.detail, /"worker":"west"/)
  await a.restart()
  a.allow()
  const turn = await a.result(a.taskId)
  assert.equal(turn.actions?.[0]?.state, 'confirmed')
  assert.deepEqual(a.actions(), ['inspect', 'assign'])
})

test('no automatic business validation is claimed for an unconfigured write', async (t) => {
  const a = await queue(t, 'plain', 'west')
  assert.match(a.q!.detail, /未配置.*检查/)
  assert.deepEqual(a.actions(), ['inspect'])
})

for (const [worker, reason] of [
  ['not-real', /唯一定位/],
  ['pilot', /节点就绪.*false/],
] as const)
  test('a missing or disqualified candidate cannot bypass evidence checks: ' + worker, async (t) => {
    const a = await queue(t, 'plain', worker, { checks })
    assert.equal(a.q, undefined)
    const turn = await a.result(a.taskId)
    assert.match(turn.reply, reason)
    assert.deepEqual(a.actions(), ['inspect'])
  })

test('a service asking to reconnect is still unresolved after a read and a finished answer', async (t) => {
  const a = await queue(t, 'connect', 'west', {}, 'read')
  a.allow()
  const turn = await a.result(a.taskId)
  assert.equal(a.item().task.status, 'unconfirmed')
  assert.equal(turn.outcome?.state, 'unconfirmed')
  assert.match(turn.outcome!.remaining[0]!.detail, /重新连接/)
  assert.match(actionNotice(turn)!, /重新连接/)
  assert.deepEqual(a.actions(), ['inspect', 'assign', 'inspect'])
})

test('enabled connector declares the only accepted result and recovery codes for a write', async (t) => {
  const receipts = [
    {
      tool: 'assign',
      field: 'receipt.code',
      confirmed: ['已派发'],
      reconnect: ['登录'],
      queued: ['受理'],
      rejected: ['退回'],
    },
  ]
  for (const [code, status] of [
    ['已派发', 'done'],
    ['受理', 'pending'],
    ['退回', 'not_applied'],
    ['登录', 'unconfirmed'],
    ['其他', 'unconfirmed'],
  ] as const) {
    const a = await queue(t, 'custom-' + code, 'west', { receipts })
    a.allow()
    const result = await a.result(a.taskId)
    assert.equal(a.item().task.status, status, code)
    if (code === '登录') assert.match(actionNotice(result)!, /重新连接/)
    assert.deepEqual(a.actions(), ['inspect', 'assign'])
  }
})
