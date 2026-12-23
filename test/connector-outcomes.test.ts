import { mcpConfig } from '../src/protocol/extensions.ts'
import { mappedRules, suggestMapping } from '../src/protocol/connector-rules.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { temp, until } from './helpers.ts'
import { agent } from './fixtures/agent.ts'
import { observe, receiptState } from '../src/host/extensions/observations.ts'
import { actionNotice } from '../src/protocol/outcome.ts'

test('an explicit application flag is actionable only when the envelope agrees', () => {
  const decide = (x: unknown) => receiptState(observe({ structuredContent: x }), false)
  for (const x of [
    { applied: false },
    { result: { applied: false, reason: 'revision mismatch' } },
    { data: { applied: false, status: 'conflict' } },
  ])
    assert.equal(decide(x), 'rejected', JSON.stringify(x))
  for (const x of [
    { status: 'unknown', applied: false },
    { status: 'pending', applied: false },
    { status: 'done', applied: false },
    { status: 'conflict' },
    { success: true, applied: false },
    { status: 503, applied: false },
    { committed: true, applied: false },
    { applied: 'false' },
    { applied: null },
    { ok: false },
    { state: 'timeout', applied: false },
  ])
    assert.equal(decide(x), 'unknown', JSON.stringify(x))
  assert.equal(decide({ status: 'queued' }), 'queued')
  assert.equal(decide({ applied: true }), 'confirmed')
  assert.equal(
    receiptState(observe({ structuredContent: { code: 1, applied: false } }), false, {
      tool: 'move',
      field: 'code',
      confirmed: [1],
    }),
    'unknown',
  )
})
const itemId = 'R-19'
const get = { name: 'get', itemId }
const put = (expectedVersion: number, zone = '北架') => ({
  name: 'move',
  itemId,
  expectedVersion,
  zone,
})
async function run(
  t: TestContext,
  mode: string,
  calls: (typeof get | ReturnType<typeof put> | string)[],
  configured = false,
  request = '把 R-19 移到北架，再查一次。',
  approve = true,
) {
  const path = join(temp(t), 'inventory.json')
  writeFileSync(
    path,
    JSON.stringify({ rows: [{ itemId, zone: '展柜', version: 3, memo: '入场' }], writes: 0 }),
  )
  const v = new Map<string, string>()
  const app = await agent(t, (_, i) => {
    const call = calls[i]
    if (typeof call === 'string') return { text: call }
    if (!call) return { text: '已检查。' }
    const { name, ...args } = call
    return {
      tool: 'mcp_call',
      args: { server: 'aisle', tool: name, version: v.get(name), parameters: JSON.stringify(args) },
    }
  })
  const { runtime } = app
  await runtime.manageExtensions({
    kind: 'connector',
    revision: runtime.extensionView.revision,
    config: {
      id: 'aisle',
      description: '藏品库',
      transport: 'stdio',
      enabled: true,
      allow: ['get', 'move'],
      readOnly: ['get'],
      command: process.execPath,
      args: [resolve('test/fixtures/inventory.mjs'), path, mode],
      ...(mode.startsWith('mapped')
        ? mappedRules([
            {
              tool: 'move',
              read: 'get',
              key: 'itemId',
              identity: 'data.itemId',
              revision: 'expectedVersion',
              version: 'data.version',
              change: 'zone',
              observed: 'data.zone',
              receipt: 'applied',
              confirmed: 'true',
              rejected: 'false',
              queued: '',
            },
          ])
        : configured
          ? { receipts: [{ tool: 'move', field: 'applied', confirmed: [true], rejected: [false] }] }
          : {}),
    },
  })
  for (const entry of (await runtime.manageExtensions({ kind: 'list', id: 'aisle' })).tools!)
    v.set(entry.name, entry.version)
  const start = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: request,
  })
  const taskId = start.taskId!,
    turnId = start.turnId!,
    item = () => app.work.item(taskId)
  let approvals = 0
  for (;;) {
    await until(() => item().task.status !== 'running')
    if (!item().task.active) break
    const q = item().turns[0]!.requests.find((q) => !q.answer)!
    assert.ok(q?.kind === 'permission' && ++approvals < 5)
    if (mode === 'restart' && approvals === 2) await app.restart()
    app.send({
      kind: 'request.respond',
      taskId,
      turnId,
      requestId: q.id,
      revision: q.revision,
      answer: approve ? '允许一次' : '拒绝',
    })
  }
  const turn = await app.result(taskId)
  return {
    turn,
    task: item().task,
    record: JSON.parse(readFileSync(path, 'utf8')),
    operations: readFileSync(path + '.log', 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s)),
    approvals,
  }
}

for (const mode of ['restart', 'plain', 'configured', 'concurrent', 'mapped'])
  test(
    'a new approval and matching read-back retire only the same intended update · ' + mode,
    async (t) => {
      const { turn, record, task, approvals } = await run(
        t,
        mode,
        [get, put(3), get, put(4), get],
        mode === 'configured',
      )
      assert.equal(approvals, 2, JSON.stringify(turn.steps))
      assert.deepEqual(
        turn.actions?.map((a) => a.state),
        ['rejected', 'confirmed'],
      )
      assert.equal(turn.actions?.[0]?.replacedBy, turn.actions?.[1]?.id)
      assert.equal(turn.actions?.[1]?.readback?.status, 'matched')
      assert.equal(task.status, 'done')
      assert.equal(actionNotice(turn), undefined)
      assert.equal(record.writes, 1)
      assert.equal(record.rows[0].memo, '复测合格')
      assert.equal(record.rows[0].zone, '北架')
      assert.match(turn.requests[1]!.detail, mode === 'concurrent' ? /临时区/ : /展柜/)
    },
  )
for (const mode of ['ambiguous', 'swap', 'wrong'])
  test(
    'an uncertain receipt or mismatched identity stays uncertain and cannot be retried · ' + mode,
    async (t) => {
      const { turn, record, task, approvals } = await run(t, mode, [
        get,
        put(3),
        get,
        put(4),
        get,
        put(5),
      ])
      assert.equal(approvals, 2)
      assert.equal(task.status, 'unconfirmed')
      assert.equal(turn.actions?.[0]?.replacedBy, undefined)
      assert.equal(turn.actions?.[1]?.state, 'unknown')
      assert.equal(record.writes, 1)
    },
  )
test('stale evidence cannot elicit another approval after a rejection', async (t) => {
  const { approvals, record, operations } = await run(t, 'plain', [get, put(3), put(4)])
  assert.equal(approvals, 1)
  assert.equal(record.writes, 0)
  assert.equal(operations.length, 2)
})
test('another purpose and incomplete read-back cannot hide a rejected update', async (t) => {
  const other = await run(t, 'plain', [get, put(3), get, put(4, '外借'), get])
  assert.equal(other.turn.actions?.[0]?.replacedBy, undefined)
  assert.equal(other.task.status, 'not_applied')
  const none = await run(t, 'plain', [get, put(3), get, put(4)])
  assert.equal(none.task.status, 'unconfirmed')
  assert.equal(none.turn.actions?.[1]?.readback?.status, 'pending')
})

test('a visual mapping compiles to ordinary connector config including typed confirmations', () => {
  const m = suggestMapping(
    {
      name: 'modify',
      version: '2',
      readOnly: false,
      inputs: ['key', 'expectedVersion', 'newCode'],
      outputs: ['applied'],
    },
    { name: 'lookup', version: '1', readOnly: true, inputs: ['key'] },
  )
  assert.equal(m.revision, 'expectedVersion')
  assert.equal(m.change, 'newCode')
  const config = mcpConfig.parse({
    id: 'gallery',
    description: '馆藏',
    allow: ['lookup', 'modify'],
    readOnly: ['lookup'],
    transport: 'stdio',
    command: 'test',
    ...mappedRules([m]),
  })
  assert.equal(config.operations?.[0]?.keys[0], 'key')
  assert.equal(config.receipts?.[0]?.rejected?.[0], false)
  assert.deepEqual(config.checks?.at(-1)?.left, { read: 'lookup', field: 'code' })
  assert.deepEqual(config.checks?.at(-1)?.right, { argument: 'newCode' })
  assert.equal(config.checks?.filter((c) => 'after' in c).length, 2)
  assert.equal(
    mcpConfig.safeParse({ ...config, ...mappedRules([{ ...m, confirmed: 'false' }]) }).success,
    false,
  )
})

for (const mode of ['lost-field', 'unversioned'])
  test('a degraded read cannot drop a previous conditional check · ' + mode, async (t) => {
    const { approvals, record, operations, turn } = await run(t, mode, [get, put(3), get, put(4)])
    assert.equal(approvals, 1)
    assert.equal(record.writes, 0)
    assert.equal(operations.length, 3)
    assert.match(turn.steps.at(-1)!.summary, /上次提交未生效/)
  })
test('a mismatched acknowledgement is not enough even with a configured read-back', async (t) => {
  const { turn, record } = await run(t, 'wrong', [get, put(3), get, put(4), get], true)
  assert.equal(record.writes, 1)
  assert.equal(turn.actions?.[1]?.state, 'unknown')
  assert.equal(turn.actions?.[0]?.replacedBy, undefined)
})

test('typed visual mapping checks the read-back identity even when the expected field matches', async (t) => {
  const { turn, record, task } = await run(t, 'mapped-swap', [get, put(3), get, put(4), get])
  assert.equal(record.writes, 1)
  assert.notEqual(turn.actions?.[1]?.readback?.status, 'matched')
  assert.equal(turn.actions?.[0]?.replacedBy, undefined)
  assert.notEqual(task.status, 'done')
})

const proposal = '已查到 R-19，下一步需要更新区域，数据尚未改变。请确认是否执行。'
test('a prose confirmation after a live read can be corrected into a real approval, not a grant', async (t) => {
  const { turn, approvals, record } = await run(t, 'plain', [get, proposal, put(3), get, put(4), get])
  assert.equal(turn.proposalRepair, turn.revision)
  assert.equal(turn.proposalGap, undefined)
  assert.equal(approvals, 2)
  assert.equal(record.writes, 1)
  assert.equal(turn.actions?.at(-1)?.readback?.status, 'matched')
  const denied = await run(t, 'plain', [get, proposal, put(3)], false, undefined, false)
  assert.equal(denied.approvals, 1)
  assert.equal(denied.record.writes, 0)
  assert.deepEqual(denied.operations, [get])
})
test('repeated prose without approval remains pending and cannot be mistaken for a completed write', async (t) => {
  const { turn, record, approvals } = await run(t, 'plain', [get, proposal, proposal, put(3)])
  assert.ok(turn.proposalGap)
  assert.ok(turn.outcome?.remaining.some((r) => r.detail === turn.proposalGap))
  assert.equal(record.writes, 0)
  assert.equal(approvals, 0)
})
test('read-only instructions and business questions never suggest a write', async (t) => {
  for (const [text, reply] of [
    ['只查询记录，先不要更新。', proposal],
    ['查一下能否移到北架。', '您想先选哪个展架？'],
  ]) {
    const { turn, record, approvals } = await run(t, 'plain', [get, reply!, put(3)], false, text)
    assert.equal(turn.proposalRepair, undefined)
    assert.equal(record.writes, 0)
    assert.equal(approvals, 0)
  }
})
