import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { actionNotice } from '../src/protocol/outcome.ts'
import { agent } from './fixtures/agent.ts'
import { temp, until } from './helpers.ts'

const alpha = 'D-17',
  beta = 'N-83'
const card = (id: string) => ['card', { id }] as const
const file = (id: string, version: number) => ['file', { id, version }] as const
const rule = (field: string, argument: string, after = false) => ({
  tool: 'file',
  label: field,
  left: { read: 'card', field },
  op: 'eq',
  right: { argument },
  ...(after ? { after } : {}),
})
const checks = [
  rule('id', 'id'),
  rule('version', 'version'),
  {
    tool: 'file',
    label: '审核',
    left: { read: 'card', field: 'approved' },
    op: 'eq',
    right: { value: true },
  },
  rule('id', 'id', true),
  {
    tool: 'file',
    label: '已入库',
    after: true,
    left: { read: 'card', field: 'phase' },
    op: 'eq',
    right: { value: '归档' },
  },
]
type Call = readonly [string, Record<string, unknown>]
async function archive(t: TestContext, calls: Call[], config = {}, conditions = {}) {
  const path = join(temp(t), 'register')
  const init = {
    rows: [
      { id: alpha, approved: true, phase: '登记', version: 3 },
      { id: beta, approved: true, phase: '登记', version: 9 },
    ],
    ...conditions,
  }
  writeFileSync(path, JSON.stringify(init))
  const versions = new Map<string, string>()
  const app = await agent(t, (request, i) => {
    const call = calls[i]
    if (!call || !request.tools?.some((v) => v.function.name === 'mcp_call')) return { text: '见回执' }
    const [tool, args] = call
    if (tool === 'catalog') return { tool: 'mcp_catalog', args: { server: 'archive' } }
    if (tool === 'batch')
      return {
        tool: 'mcp_read_many',
        args: {
          server: 'archive',
          tool: args.tool,
          version: versions.get(String(args.tool)),
          from: args.from,
          queries:
            args.objectQueries ??
            (args.queries as unknown[] | undefined)?.map((v) => JSON.stringify(v)),
        },
      }
    return {
      tool: 'mcp_call',
      args: { server: 'archive', tool, version: versions.get(tool), parameters: JSON.stringify(args) },
    }
  })
  await app.runtime.manageExtensions({
    kind: 'connector',
    revision: app.runtime.extensionView.revision,
    config: {
      id: 'archive',
      enabled: true,
      description: '档案室',
      transport: 'stdio',
      command: process.execPath,
      args: [resolve('test/fixtures/archive.mjs'), path],
      readOnly: ['card', 'roster'],
      allow: ['file', 'card', 'clear', 'roster'],
      ...config,
    },
  })
  const list = await app.runtime.manageExtensions({ kind: 'list', id: 'archive' })
  for (const { name, version } of list.tools!) versions.set(name, version)
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '各归档一次，先查后写，排队也要接着办另一份。',
  }).taskId!
  const item = () => app.work.item(taskId)
  async function done() {
    await until(() => {
      const { task, turns } = item()
      const turn = turns.at(-1)!
      if (task.status === 'waiting') {
        const q = turn.requests.find((q) => !q.answer)!
        assert.equal(q.kind, 'permission')
        app.send({
          kind: 'request.respond',
          taskId,
          turnId: turn.id,
          requestId: q.id,
          revision: q.revision,
          answer: '允许一次',
        })
      }
      return !task.active
    })
    return item().turns.at(-1)!
  }
  const turn = await done()
  const events = () =>
    readFileSync(path + '.events', 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s) as Call)
  const writes = () =>
    events()
      .filter(([tool]) => tool !== 'card')
      .map(([tool, args]) => [tool, args.id])
  return { ...app, taskId, turn, path, item, done, events, writes }
}

test('each independently read object binds its own facts and its own postcondition, in either discovery order', async (t) => {
  for (const order of [
    [card(alpha), card(beta)],
    [card(beta), card(alpha)],
  ]) {
    const a = await archive(t, [...order, file(alpha, 3), card(alpha), file(beta, 9), card(beta)], {
      checks,
    })
    assert.deepEqual(a.writes(), [
      ['file', alpha],
      ['file', beta],
    ])
    assert.deepEqual(
      a.turn.actions?.map((s) => s.readback?.status),
      ['matched', 'matched'],
    )
    assert.equal(
      a.turn.requests[0]!.verification?.sourceIds[0],
      a.turn.sources![order[0]![1].id === alpha ? 0 : 1]!.id,
    )
  }
})

const operations = [
  { tool: 'file', keys: ['id'] },
  { tool: 'clear', keys: ['id'], requires: { tool: 'file', keys: ['replacement'] } },
]
const clear = (id: string, replacement: string) => ['clear', { id, replacement }] as const
test('queue one, finish the other and never reissue an accepted write with a new version', async (t) => {
  for (const config of [{ checks, operations }, {}]) {
    const a = await archive(
      t,
      [card(alpha), card(beta), file(alpha, 3), card(alpha), file(alpha, 4), file(beta, 9), card(beta)],
      config,
      { queue: alpha },
    )
    assert.deepEqual(a.writes(), [
      ['file', alpha],
      ['file', beta],
    ])
    assert.deepEqual(
      a.turn.actions?.map((s) => s.state),
      ['queued', 'confirmed'],
    )
    assert.ok(a.turn.actions?.[0]?.target?.includes(alpha))
    assert.equal(a.item().task.status, 'pending')
    assert.equal(a.item().task.outcome?.remaining.filter((r) => r.kind === 'action').length, 1)
    assert.equal(a.turn.requests.length, 2)
  }
})
test('a dependent action waits on its precise prerequisite and survives manual reconciliation', async (t) => {
  const a = await archive(
    t,
    [
      card(alpha),
      card(beta),
      file(alpha, 3),
      file(beta, 9),
      card(beta),
      clear(beta, alpha),
      clear(alpha, beta),
    ],
    { checks, operations },
    { queue: alpha },
  )
  assert.deepEqual(a.writes(), [
    ['file', alpha],
    ['file', beta],
    ['clear', alpha],
  ])
  const taskId = a.taskId
  const action = a.turn.actions![0]!
  await a.restart()
  a.send({
    kind: 'effect.resolve',
    taskId,
    turnId: a.turn.id,
    effectId: action.id,
    outcome: 'confirmed',
    evidence: '档案室确认收妥并已入库',
  })
  assert.equal(a.item().task.status, 'partial')
  assert.match(
    a.item().task.outcome?.remaining.find((r) => r.kind === 'check')?.detail ?? '',
    /clear.*N-83/,
  )
})
test('losing the reply blocks the same logical operation across revisions, not another declared target', async (t) => {
  const a = await archive(
    t,
    [card(alpha), card(beta), file(alpha, 3), file(alpha, 4), file(beta, 9)],
    { operations },
    { drop: alpha },
  )
  assert.deepEqual(a.writes(), [
    ['file', alpha],
    ['file', beta],
  ])
  assert.deepEqual(
    a.turn.actions?.map((s) => s.state),
    ['unknown', 'confirmed'],
  )
  assert.equal(a.item().task.status, 'unconfirmed')
})
test('a preflight failure appears once and stops equivalent fruitless submissions', async (t) => {
  const a = await archive(t, [card(beta), ...Array.from({ length: 10 }, () => file(beta, 5))], {
    checks,
    operations,
  })
  assert.deepEqual(a.writes(), [])
  assert.ok(a.turn.steps.length <= 4)
  assert.equal(a.item().task.status, 'partial')
  assert.equal(a.turn.outcome?.remaining.length, 1)
  assert.match(a.turn.outcome!.remaining[0]!.detail, /N-83.*9/)
})

test('a queued write is settled after restart only by the original query and confirmed postcondition', async (t) => {
  const calls: Call[] = [card(alpha), file(alpha, 3)]
  const a = await archive(t, calls, { checks, operations }, { queue: alpha })
  assert.equal(a.turn.actions![0]!.state, 'queued')
  await a.restart()
  const state = JSON.parse(readFileSync(a.path, 'utf8'))
  state.rows[0].phase = '归档'
  state.rows[1].phase = '归档'
  writeFileSync(a.path, JSON.stringify(state))
  for (const id of [beta, alpha]) {
    calls[a.calls.length] = card(id)
    a.send({ kind: 'task.send', taskId: a.taskId, text: '现在查一遍 ' + id })
    const turn = await a.done()
    const queued = id === beta
    assert.equal(a.item().task.status, queued ? 'pending' : 'done')
    assert.equal(a.item().turns[0]!.actions![0]!.state, queued ? 'queued' : 'confirmed')
    if (queued) assert.equal(turn.outcome?.remaining[0]?.reference, a.turn.actions![0]!.id)
    else assert.equal(a.item().turns[0]!.actions![0]!.readback?.sourceId, turn.sources![0]!.id)
  }
  assert.deepEqual(a.writes(), [['file', alpha]])
})
test('unchanged polling yields after three identical snapshots', async (t) => {
  const a = await archive(
    t,
    [card(alpha), file(alpha, 3), ...Array.from({ length: 10 }, () => card(alpha))],
    { checks, operations },
    { queue: alpha },
  )
  assert.equal(a.turn.synthesis?.reason, 'polling')
  assert.equal(a.events().length, 5)
  assert.equal(a.item().task.status, 'pending')
})

test('bulk reads are deduplicated, usable as individual evidence and cannot dispatch mutations', async (t) => {
  const a = await archive(
    t,
    [
      ['catalog', {}],
      [
        'batch',
        {
          tool: 'file',
          queries: [
            { id: alpha, version: 3 },
            { id: beta, version: 9 },
          ],
        },
      ],
      ['batch', { tool: 'card', queries: [{ id: beta }, { id: alpha }, { id: beta }] }],
      file(alpha, 3),
      file(beta, 9),
      ['batch', { tool: 'card', queries: [{ id: alpha }, { id: beta }] }],
    ],
    { checks, operations },
  )
  assert.equal(a.events().filter(([name]) => name === 'card').length, 4)
  assert.deepEqual(a.writes(), [
    ['file', alpha],
    ['file', beta],
  ])
  assert.equal(a.turn.requests.length, 2)
  assert.deepEqual(
    a.turn.actions?.map((a) => a.state),
    ['confirmed', 'confirmed'],
  )
  assert.equal(
    a.calls[0]!.tools!.some((t) => t.function.name === 'mcp_read_many'),
    false,
  )
  assert.equal(
    a.calls[1]!.tools!.some((t) => t.function.name === 'mcp_read_many'),
    true,
  )
})

test('batch expansion uses actual row IDs after host filtering, not position or invented values', async (t) => {
  const from = {
    read: 'roster',
    rows: 'items',
    field: 'id',
    argument: 'id',
    where: { field: 'version', op: 'gte', value: '3' },
    limit: 2,
  }
  const calls: Call[] = [
    ['catalog', {}],
    ['roster', {}],
    ['batch', { tool: 'card', from }],
  ]
  const rows = [
    { id: 'dropped', version: 1 },
    { id: 'C-98', version: 9 },
    { id: 'G-50', version: 3 },
    { id: 'last', version: 7 },
  ]
  for (const order of [rows, [...rows].reverse()]) {
    const a = await archive(t, calls, {}, { rows: order })
    assert.deepEqual(
      a.events().slice(1),
      order
        .filter((r) => r.version >= 3)
        .slice(0, 2)
        .map((r) => card(r.id)),
    )
    assert.deepEqual(
      a.turn.sources?.map((s) => s.tool),
      ['roster', 'card', 'card'],
    )
  }
})

test('continuing a pending group keeps the unrelated unsent job until the corrected object is sent', async (t) => {
  const calls: Call[] = [card(alpha), card(beta), file(alpha, 3), file(beta, 6)]
  const a = await archive(t, calls, { checks, operations }, { queue: alpha })
  const taskId = a.taskId
  const first = a.turn
  assert.equal(first.outcome?.remaining.length, 2)
  a.send({ kind: 'task.send', taskId, text: '继续处理未完成项，先核实进展。', continueFrom: first.id })
  const interim = await a.done()
  assert.match(interim.outcome!.remaining.find((r) => r.kind === 'check')?.detail ?? '', /N-83/)
  a.send({
    kind: 'effect.resolve',
    taskId,
    turnId: first.id,
    effectId: first.actions![0]!.id,
    outcome: 'confirmed',
    evidence: '已经人工核实 D-17 归档。',
  })
  assert.equal(a.item().task.status, 'partial')
  const start = a.calls.length
  calls[start] = card(beta)
  calls[start + 1] = file(beta, 9)
  calls[start + 2] = card(beta)
  a.send({
    kind: 'task.send',
    taskId,
    continueFrom: interim.id,
    text: '继续，核实编号后按最新修订号归档。',
  })
  const done = await a.done()
  assert.deepEqual(a.writes(), [
    ['file', alpha],
    ['file', beta],
  ])
  assert.deepEqual(done.outcome?.remaining, [])
  assert.equal(a.item().task.status, 'done')
})

test('three independent cards in reversed order distinguish rejection, a queue and an applied change', async (t) => {
  const third = 'V-89'
  const rows = [alpha, beta, third].map((id, index) => ({
    id,
    version: index + 2,
    approved: true,
    phase: id === beta ? '锁定' : '登记',
  }))
  const a = await archive(
    t,
    [
      card(third),
      card(beta),
      card(alpha),
      file(alpha, 2),
      file(beta, 3),
      file(third, 4),
      card(third),
      card(alpha),
    ],
    { checks, operations },
    { rows, queue: alpha },
  )
  assert.deepEqual(a.writes(), [
    ['file', alpha],
    ['file', beta],
    ['file', third],
  ])
  assert.deepEqual(
    a.turn.actions?.map((s) => s.state),
    ['queued', 'rejected', 'confirmed'],
  )
  assert.equal(a.item().task.status, 'pending')
  a.send({
    kind: 'effect.resolve',
    taskId: a.taskId,
    turnId: a.turn.id,
    effectId: a.turn.actions![0]!.id,
    outcome: 'confirmed',
    evidence: 'D-17 已通过后台回查。',
  })
  assert.equal(a.item().task.status, 'not_applied')
  assert.deepEqual(
    a.item().task.outcome?.remaining.map((r) => r.reference),
    [a.turn.actions![1]!.id],
  )
})

test('declining an unsent item cannot settle a separate pending receipt or be applied twice', async (t) => {
  const a = await archive(
    t,
    [card(alpha), card(beta), file(alpha, 3), file(beta, 7)],
    { checks, operations },
    { queue: alpha },
  )
  const check = a.turn.outcome!.remaining.find((r) => r.kind === 'check')!
  assert.ok(check.reference)
  const action = {
    kind: 'check.dismiss' as const,
    taskId: a.taskId,
    turnId: a.turn.id,
    reference: check.reference,
  }
  a.send(action)
  assert.throws(() => a.send(action), /待办/)
  assert.equal(a.item().task.status, 'pending')
  assert.deepEqual(
    a.item().task.outcome?.remaining.map((r) => r.kind),
    ['action'],
  )
  assert.equal(a.item().turns[0]!.actions![0]!.state, 'queued')
  assert.deepEqual(a.writes(), [['file', alpha]])
})

test('a new local conversation discovers exact MCP versions before offering an executable call', async (t) => {
  const path = join(temp(t), 'register')
  writeFileSync(
    path,
    JSON.stringify({ rows: [{ id: alpha, approved: true, phase: '登记', version: 3 }] }),
  )
  const a = await agent(
    t,
    (req, i) => {
      if (!i) return { tool: 'mcp_catalog', args: { server: 'archive' } }
      if (i === 1) {
        const list = JSON.parse(req.messages.find((m) => m.role === 'tool')!.content)
        return {
          tool: 'mcp_call',
          args: {
            server: 'archive',
            tool: 'card',
            version: list[0].version,
            parameters: JSON.stringify({ id: alpha }),
          },
        }
      }
      return { text: '借阅卡已查回。' }
    },
    true,
  )
  await a.runtime.manageExtensions({
    kind: 'connector',
    revision: a.runtime.extensionView.revision,
    config: {
      id: 'archive',
      enabled: true,
      description: '档案室',
      transport: 'stdio',
      command: process.execPath,
      args: [resolve('test/fixtures/archive.mjs'), path],
      readOnly: ['card'],
      allow: ['card'],
    },
  })
  const id = a.send({ kind: 'task.start', agentId: 'default', text: '请查询借阅卡。' }).taskId!
  const turn = await a.result(id)
  const offered = (i: number) => a.calls[i]!.tools!.map((t) => t.function.name)
  assert.ok(offered(0).includes('mcp_catalog'))
  assert.ok(!offered(0).includes('mcp_call'))
  assert.ok(offered(1).includes('mcp_call'))
  assert.equal(turn.sources?.length, 1)
})

test('declared nonstandard identifiers bind nested card facts without skipping a newer failing revision', async (t) => {
  const { queryKeys, checkWrite } = await import('../src/host/extensions/checks.ts')
  const { mcpConfig } = await import('../src/protocol/extensions.ts')
  const { attach } = await import('../src/host/files/resources.ts')
  const a = await agent(t, () => ({ text: '准备核对。' }))
  const taskId = a.send({ kind: 'task.start', agentId: 'default', text: '领取卡片。' }).taskId!
  const turn = await a.result(taskId)
  const config = mcpConfig.parse({
    id: 'shelf',
    description: '仓位服务',
    enabled: true,
    transport: 'stdio',
    command: process.execPath,
    args: [],
    allow: ['card', 'file'],
    readOnly: ['card'],
    operations: [{ tool: 'file', keys: ['lot'] }],
    checks: [rule('record.lot', 'lot'), rule('version', 'version')],
  })
  const row = (lot: string, version: number) => {
    const resource = attach(
      a.db,
      '凭单.json',
      Buffer.from(JSON.stringify({ record: { lot }, version })),
    )
    return {
      id: resource.id,
      resource,
      server: 'shelf',
      tool: 'card',
      version: '1',
      content: 'body' as const,
      discussion: 'absent' as const,
      captured: Date.now(),
      more: false,
      limited: false,
      origin: {
        parameters: lot,
        attempt: 1,
        connection: 'same',
        revision: 0,
        keys: queryKeys({ lot }, config),
      },
    }
  }
  turn.sources = [row(alpha, 4), row(beta, 6)]
  const verify = () => checkWrite(a.db, turn, config, 'same', 'file', { lot: alpha, version: 4 })
  assert.equal(verify().checkedSources?.[0], turn.sources[0]?.id)
  turn.sources.push(row(alpha, 5), row(beta, 7))
  assert.throws(verify, /version 5/)
})
test('channels distinguish a queued card, a refusal and a missing reply by target', async (t) => {
  const third = 'S-70'
  const rows = [alpha, beta, third].map((id, index) => ({
    id,
    version: index + 2,
    approved: true,
    phase: id === beta ? '锁定' : '登记',
  }))
  const a = await archive(
    t,
    [card(alpha), card(beta), card(third), file(alpha, 2), file(beta, 3), file(third, 4)],
    { checks, operations },
    { rows, queue: alpha, drop: third },
  )
  assert.deepEqual(
    a.turn.actions!.map((d) => d.state),
    ['queued', 'rejected', 'unknown'],
  )
  const note = actionNotice(a.turn)!
  assert.match(note, /D-17.*排队/)
  assert.match(note, /N-83.*未执行/)
  assert.match(note, /S-70.*核对/)
})
test('reordering JSON keys cannot keep an unchanged preflight failure in a loop', async (t) => {
  const calls: Call[] = [card(beta)]
  for (let i = 0; i < 7; i++) calls.push(i % 2 ? file(beta, 1) : ['file', { version: 1, id: beta }])
  const a = await archive(t, calls, { checks, operations })
  assert.deepEqual(a.writes(), [])
  assert.equal(a.turn.steps.length, 4)
  assert.equal(a.turn.synthesis?.reason, 'blocked')
})
test('direct JSON objects and serialized arguments share the same read-only batch and deduplication', async (t) => {
  const a = await archive(
    t,
    [
      ['catalog', {}],
      [
        'batch',
        { tool: 'card', objectQueries: [{ id: beta }, JSON.stringify({ id: alpha }), { id: beta }] },
      ],
      [
        'batch',
        {
          tool: 'file',
          objectQueries: [
            { id: alpha, version: 3 },
            { id: beta, version: 9 },
          ],
        },
      ],
    ],
    { checks, operations },
  )
  assert.equal(a.turn.steps[1]?.status, 'done')
  assert.equal(a.turn.steps[2]?.status, 'error')
  assert.equal(a.turn.requests.length, 0)
  assert.deepEqual(
    a
      .events()
      .map(([tool, args]) => tool + '/' + args.id)
      .sort(),
    ['card/' + alpha, 'card/' + beta],
  )
  assert.equal(a.turn.sources?.length, 2)
})

test('explicit local connector work keeps a stable prefix but a guessed version never requests approval', async (t) => {
  const path = join(temp(t), 'register')
  writeFileSync(path, JSON.stringify({ rows: [{ id: 'K-530', phase: '登记', version: 3 }] }))
  const a = await agent(
    t,
    (req, i) => {
      if (i === 0)
        return {
          tool: 'mcp_call',
          args: {
            server: 'archivist',
            tool: 'file',
            version: 'aaaabbbbccccdddd',
            parameters: '{"id":"K-530","version":3}',
          },
        }
      if (i === 1) return { tool: 'mcp_catalog', args: { server: 'archivist' } }
      if (i === 2) {
        const list = JSON.parse(req.messages.findLast((m) => m.role === 'tool')!.content)
        return {
          tool: 'mcp_call',
          args: {
            server: 'archivist',
            tool: 'card',
            version: list.find((r: { name: string }) => r.name === 'card').version,
            parameters: '{"id":"K-530"}',
          },
        }
      }
      return { text: '登记。' }
    },
    true,
  )
  await a.runtime.manageExtensions({
    kind: 'connector',
    revision: a.runtime.extensionView.revision,
    config: {
      id: 'archivist',
      enabled: true,
      description: '资料存放处',
      transport: 'stdio',
      command: process.execPath,
      args: [resolve('test/fixtures/archive.mjs'), path],
      readOnly: ['card'],
      allow: ['file', 'card'],
    },
  })
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '使用 archivist 连接器核实 K-530 借阅进度，再决定是否归档。',
  }).taskId!
  await until(() => {
    const task = a.work.item(id).task
    return task.status === 'waiting' || !task.active
  })
  const turn = a.work.item(id).turns[0]!
  assert.equal(turn.requests.length, 0)
  assert.ok(a.calls[0]?.tools?.some((t) => t.function.name === 'mcp_call'))
  assert.ok(a.calls[0]?.tools?.some((t) => t.function.name === 'mcp_read_many'))
  for (const call of a.calls.slice(1)) assert.deepEqual(call.tools, a.calls[0]?.tools)
  assert.equal(turn.sources?.length, 1)
  assert.deepEqual(JSON.parse(readFileSync(path + '.events', 'utf8')), ['card', { id: 'K-530' }])
  const other = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '解释 archivists 和新词的区别。',
  }).taskId!
  await a.result(other)
  assert.ok(
    !a.calls
      .at(-1)!
      .tools!.some((t) => t.function.name === 'mcp_call' || t.function.name === 'mcp_read_many'),
  )
})
