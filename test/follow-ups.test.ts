import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { printJob } from './fixtures/print-job.ts'
import { temp, until } from './helpers.ts'
import { taskNotifications } from '../web/state/notifications.ts'
import type { FollowUp } from '../src/protocol/views.ts'
import { envelope } from '../src/protocol/commands.ts'
import { localOwner } from '../src/host/store.ts'

async function setup(t: TestContext, mode = 'offline', fallback = false) {
  const sheet = printJob(join(temp(t), 'ticket'), mode, 'LM-845')
  if (fallback) {
    delete sheet.config.checks
    delete sheet.config.operations
    delete sheet.config.receipts
  }
  const versions = new Map<string, string>()
  const write = mode !== 'offline'
  const app = await agent(t, (_, i) => {
    if (!i || (i === 1 && write) || (i === 3 && !write)) {
      const tool = i === 1 ? 'release' : 'sheet'
      return {
        tool: 'mcp_call',
        args: {
          server: 'pressroom',
          tool,
          version: versions.get(tool),
          parameters: JSON.stringify({ id: sheet.id, ...(i === 1 ? { edition: 4 } : {}) }),
        },
      }
    }
    return { text: i === 2 ? '纸张是 32 开。' : i > 2 ? '已查原单。' : '等待核实。' }
  })
  await app.runtime.manageExtensions({
    kind: 'connector',
    revision: app.runtime.extensionView.revision,
    config: sheet.config,
  })
  const list = await app.runtime.manageExtensions({ kind: 'list', id: sheet.config.id })
  for (const tool of list.tools!) versions.set(tool.name, tool.version)
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '查印务室原单' + (write ? '，制版通过按核对版次提交一次。' : '，若断线等待恢复，沿用原单。'),
  }).taskId!
  const item = () => app.work.item(taskId)
  if (write) {
    const turn = await until(() => item().turns.find((v) => v.status === 'waiting'))
    const q = turn.requests[0]!
    app.send({
      kind: 'request.respond',
      taskId,
      turnId: turn.id,
      requestId: q.id,
      revision: q.revision,
      answer: '允许一次',
    })
  }
  const turn = await app.result(taskId)
  function pending() {
    const v = item().followUps?.[0]
    assert.ok(v, 'expected a resumable check')
    return v
  }
  const act = (
    operation: 'pause' | 'resume' | 'check' | 'dismiss' | 'continue' | 'finish',
    v = pending(),
  ) =>
    app.send({
      kind: 'followup.update',
      taskId,
      id: v.id,
      revision: v.revision,
      operation,
    })
  const event = (version: number, v: FollowUp = pending(), overrides = {}) =>
    app.send({
      kind: 'followup.event',
      taskId,
      id: v.id,
      server: 'pressroom',
      subject: v.subject,
      version,
      type: 'record.changed',
      ...overrides,
    })
  return { ...app, item, taskId, pending, sheet, act, event, turn }
}
test('an offline read survives a side conversation and restart without replaying anything', async (t) => {
  const a = await setup(t)
  const original = a.pending()
  assert.equal(original.state, 'waiting')
  assert.equal(a.item().task.status, 'partial')
  assert.equal(a.item().task.outcome?.remaining.length, 1)
  assert.match(a.item().task.outcome!.remaining[0]!.detail, /LM-845/)
  assert.ok(!JSON.stringify(original).includes('parameters'))
  await a.restart()
  a.send({ kind: 'task.send', taskId: a.taskId, text: '顺便问一下纸张规格？' })
  const question = await a.result(a.taskId)
  assert.equal(question.reply, '纸张是 32 开。')
  assert.equal(a.item().task.status, 'partial')
  assert.equal(a.item().task.outcome?.remaining[0]?.reference, original.id)
  assert.doesNotMatch(a.calls[2]!.messages.at(-1)!.content, /LM-845/)
  await a.restart()
  assert.equal(a.pending().id, original.id)
  assert.equal(a.sheet.events().length, 1)
  a.sheet.save({ online: true })
  a.send({ kind: 'task.send', taskId: a.taskId, text: '服务恢复了，继续查原单。' })
  const result = await a.result(a.taskId)
  assert.match(a.calls[3]!.messages.at(-1)!.content, /LM-845/)
  assert.equal(result.outcome?.remaining.length, 0)
  assert.equal(a.item().task.status, 'done')
  assert.deepEqual(
    a.sheet.events().map((r) => r.args),
    [{ id: a.sheet.id }, { id: a.sheet.id }],
  )
})
test('dismiss, unlike pause, does not wake after an event or later reauthorization', async (t) => {
  const a = await setup(t)
  const wait = a.pending()
  const cmd = envelope(a.db.identity, {
    kind: 'followup.update',
    taskId: a.taskId,
    id: wait.id,
    revision: wait.revision,
    operation: 'dismiss',
  })
  assert.throws(() => a.work.dispatch({ subject: 'remote', access: 'control' }, cmd), /主机/)
  const receipt = a.work.dispatch(localOwner, cmd)
  assert.deepEqual(a.work.dispatch(localOwner, cmd), receipt)
  assert.equal(a.item().task.outcome?.remaining.length, 0)
  assert.equal(a.item().task.outcome?.state, 'replied')
  assert.equal(a.pending().state, 'dismissed')
  assert.throws(() => a.act('resume', wait), /更新|已结束/)
  a.sheet.save({ online: true })
  a.event(4, wait)
  await a.restart()
  assert.equal(a.sheet.events().length, 1)
  assert.equal(a.pending().state, 'dismissed')
})
test('a paused lookup consumes only the latest matching event once after restart', async (t) => {
  const a = await setup(t)
  const w = a.pending()
  a.act('pause')
  assert.throws(() => a.act('check', w), /更新/)
  a.event(3, w, { subject: 'wrong' })
  a.event(3, w, { server: 'different' })
  a.event(3, w)
  a.event(2, w)
  a.event(3, w)
  await a.restart()
  assert.equal(a.pending().state, 'paused')
  assert.equal(a.pending().lastEvent, 3)
  assert.equal(a.sheet.events().length, 1)
  const notices = taskNotifications()
  const watch = () => notices({ cursor: a.db.cursor, tasks: [a.item().task] })
  watch()
  a.sheet.save({ online: true })
  a.act('resume')
  await until(() => a.pending().state === 'ready')
  assert.match(a.pending().message!, /原单|查回/)
  assert.ok(a.pending().proof?.id)
  assert.equal(watch().length, 1)
  a.event(2, w)
  a.event(3, w)
  assert.equal(watch().length, 0)
  await a.restart()
  assert.equal(a.sheet.events().length, 2)
  assert.equal(a.calls.length, 2)
  a.act('finish')
  assert.equal(a.item().task.outcome?.remaining.length, 0)
})
test('reconnection looks up the original sheet, preserves uncertainty without acknowledgement and never posts twice', async (t) => {
  const a = await setup(t, 'link')
  assert.equal(a.item().task.status, 'unconfirmed')
  const w = a.pending()
  assert.equal(w.reason, 'connection')
  a.sheet.save({ progress: '已下印' })
  a.act('check')
  await until(() => a.pending().state === 'ready')
  const item = a.item()
  assert.equal(item.turns[0]!.actions![0]?.readback?.status, 'matched')
  assert.equal(item.task.status, 'unconfirmed')
  assert.equal(item.task.outcome?.remaining.length, 1)
  assert.throws(() => a.act('finish'), /核对/)
  a.send({
    kind: 'effect.resolve',
    taskId: a.taskId,
    turnId: a.turn.id,
    effectId: w.effectId!,
    outcome: 'confirmed',
    evidence: '印务室当面复核，已完成。',
  })
  assert.equal(a.item().task.status, 'done')
  assert.deepEqual(
    a.sheet.events().map((e) => e.name),
    ['sheet', 'release', 'sheet'],
  )
})
test('a queued submission can complete from a matching event, a replay never reads or writes a second time', async (t) => {
  const a = await setup(t, 'queue')
  const wait = a.pending()
  assert.equal(a.item().task.status, 'pending')
  a.sheet.save({ progress: '已下印' })
  a.event(6, wait)
  a.event(5, wait)
  a.event(6, wait)
  await until(() => a.item().task.status === 'done')
  a.event(7, wait)
  await a.restart()
  assert.deepEqual(
    a.sheet.events().map((e) => e.name),
    ['sheet', 'release', 'sheet'],
  )
  assert.equal(a.item().turns[0]?.actions?.[0]?.state, 'confirmed')
  assert.equal(a.item().task.outcome?.remaining.length, 0)
  assert.equal(a.calls.length, 3)
})

test('real HTTP MCP reauthorization wakes an offline query, preserves the read definition and does not wake after acceptance', async (t) => {
  const { httpTools } = await import('./fixtures/mcp-http.ts')
  const { readResource } = await import('../src/host/files/resources.ts')
  const http = await httpTools()
  t.after(async () => http.close())
  let version = ''
  const a = await agent(t, (_, i) =>
    !i
      ? {
          tool: 'mcp_call',
          args: { server: 'warehouse', tool: 'inventory', parameters: '{}', version },
        }
      : { text: '等待授权' },
  )
  const config = {
    id: 'warehouse',
    description: '仓储',
    url: http.url,
    enabled: true,
    transport: 'http',
    allow: ['inventory'],
    readOnly: ['inventory'],
    temporary: true,
  }
  await a.runtime.manageExtensions({
    kind: 'connector',
    config,
    credential: 'test-token-first',
    revision: a.runtime.extensionView.revision,
  })
  version = (await a.runtime.manageExtensions({ kind: 'list', id: config.id })).tools![0]!.version
  http.set('reauth')
  const { taskId } = a.send({ kind: 'task.start', agentId: 'default', text: '核实当前仓储数量' })
  await a.result(taskId!)
  const row = () => a.work.item(taskId!).followUps![0]!
  assert.equal(row().reason, 'connection')
  assert.equal(http.calls, 1)
  await a.restart()
  const reconnect = () =>
    a.runtime.manageExtensions({
      kind: 'credential',
      id: config.id,
      credential: 'test-token-second',
      revision: a.runtime.extensionView.revision,
    })
  http.set('ok')
  await reconnect()
  await until(() => row().state === 'ready')
  assert.equal(http.calls, 2)
  assert.match(readResource(a.db, row().proof!).toString(), /第二仓 21/)
  assert.equal(a.calls.length, 2)
  a.send({
    kind: 'followup.update',
    taskId: taskId!,
    id: row().id,
    revision: row().revision,
    operation: 'finish',
  })
  await reconnect()
  await a.restart()
  assert.equal(http.calls, 2)
  assert.doesNotMatch(JSON.stringify(a.db.list('followUps')), /test-token-/)
})
test('a resolved query is bounded to its original service, even across compatible tool names', async (t) => {
  const a = await setup(t)
  const other = printJob(join(temp(t), 'ticket'), 'ready', a.sheet.id)
  await a.runtime.manageExtensions({
    kind: 'remove',
    revision: a.runtime.extensionView.revision,
    id: other.config.id,
  })
  await a.runtime.manageExtensions({
    kind: 'connector',
    revision: a.runtime.extensionView.revision,
    config: other.config,
  })
  a.act('check')
  await until(() => a.pending().state === 'waiting')
  assert.match(a.pending().message ?? '', /变化|停用/)
  assert.equal(other.events().length, 0)
  assert.equal(a.sheet.events().length, 1)
})

test('continue explicitly attaches the immutable proof and closes only its own pending read', async (t) => {
  const a = await setup(t)
  a.sheet.save({ online: true })
  a.act('check')
  await until(() => a.pending().state === 'ready')
  const id = a.pending().proof!.id
  a.act('continue')
  const response = await a.result(a.taskId)
  assert.equal(response.files[0], id)
  assert.ok(response.inlineText?.includes(id))
  assert.equal(a.pending().state, 'done')
  assert.equal(a.item().task.status, 'done')
  assert.equal(a.sheet.events().length, 2)
})

test('a known read that loses its transport before tool discovery leaves a real check without inventing a source', async (t) => {
  const { httpTools } = await import('./fixtures/mcp-http.ts')
  const http = await httpTools()
  t.after(async () => http.close())
  let version = ''
  const a = await agent(t, (_, i) =>
    !i
      ? { tool: 'mcp_call', args: { server: 'shelves', tool: 'inventory', parameters: '{}', version } }
      : { text: '连接暂时不可用。' },
  )
  const config = {
    id: 'shelves',
    description: '仓储系统',
    url: http.url,
    enabled: true,
    transport: 'http',
    allow: ['inventory'],
    readOnly: ['inventory'],
    temporary: true,
  }
  await a.runtime.manageExtensions({
    kind: 'connector',
    config,
    credential: 'test-token-first',
    revision: a.runtime.extensionView.revision,
  })
  version = (await a.runtime.manageExtensions({ kind: 'list', id: config.id })).tools![0]!.version
  http.set('offline')
  const { taskId } = a.send({ kind: 'task.start', agentId: 'default', text: '帮我核对仓储信息' })
  const turn = await a.result(taskId!)
  assert.equal(turn.sources?.length ?? 0, 0)
  const w = a.work.item(taskId!).followUps?.[0]
  assert.equal(w?.state, 'waiting')
  assert.equal(a.work.item(taskId!).task.status, 'partial')
  assert.equal(http.calls, 0)
  http.set('ok')
  a.send({
    kind: 'followup.update',
    taskId: taskId!,
    id: w!.id,
    revision: w!.revision,
    operation: 'check',
  })
  await until(() => a.work.item(taskId!).followUps?.[0]?.state === 'ready')
  assert.equal(http.calls, 1)
})
test('retaining an original query requires simple identity fields', async () => {
  const { readSpec } = await import('../src/host/follow-ups.ts')
  for (const input of [
    { token: 'private' },
    { id: '3', extra: true },
    { accountKey: 'secret' },
    { keys: ['K1', 'K2'] },
    { keyword: 'one sentence' },
  ]) {
    const spec = readSpec('id', 'read-contract', input)
    assert.equal(spec.identity, undefined)
    assert.doesNotMatch(JSON.stringify(spec), /private|one sentence|secret/)
  }
  assert.deepEqual(readSpec('id', 'read-contract', { orderId: 'BH-672' }).identity, {
    orderId: 'BH-672',
  })
})

test('unconfigured reconnect uses a unique previous same-id read for human inspection only, and deduplicates unchanged proof', async (t) => {
  const a = await setup(t, 'link', true)
  const w = a.pending()
  assert.equal(w.reason, 'connection')
  assert.equal(w.tool, 'sheet')
  assert.equal(w.canQuery, true)
  assert.equal(w.target, 'LM-845')
  a.sheet.save({ progress: '已下印' })
  a.act('check')
  await until(() => a.pending().state === 'ready')
  const notice = a.item().task.followUpNotice!
  assert.ok(notice)
  a.event(8)
  await until(() => a.pending().state === 'ready' && a.sheet.events().length === 4)
  assert.deepEqual(a.item().task.followUpNotice, notice)
  assert.equal(a.item().task.status, 'unconfirmed')
  assert.equal(a.item().turns[0]!.actions![0]?.readback, undefined)
  assert.equal(a.item().turns[0]?.sources?.filter((s) => s.recovery).length, 1)
  assert.deepEqual(
    a.sheet.events().map((e) => e.name),
    ['sheet', 'release', 'sheet', 'sheet'],
  )
})
test('a batch which loses service during discovery retains one waiting item per known query', async (t) => {
  const { httpTools } = await import('./fixtures/mcp-http.ts')
  const http = await httpTools()
  t.after(async () => http.close())
  let version = ''
  const a = await agent(t, (_, i) => {
    if (!i) return { tool: 'mcp_catalog', args: { server: 'shelves' } }
    if (i === 1) {
      http.set('offline')
      return {
        tool: 'mcp_read_many',
        args: {
          server: 'shelves',
          tool: 'inventory',
          queries: [{ id: 'U3' }, { id: 'U4' }, { id: 'U3' }],
          version,
        },
      }
    }
    return { text: '等待恢复。' }
  })
  const config = {
    id: 'shelves',
    description: '仓储系统',
    url: http.url,
    enabled: true,
    transport: 'http',
    allow: ['inventory'],
    readOnly: ['inventory'],
    temporary: true,
  }
  await a.runtime.manageExtensions({
    kind: 'connector',
    config,
    credential: 'test-token-first',
    revision: a.runtime.extensionView.revision,
  })
  version = (await a.runtime.manageExtensions({ kind: 'list', id: config.id })).tools![0]!.version
  const { taskId } = a.send({ kind: 'task.start', agentId: 'default', text: '帮我核对仓储信息' })
  await a.result(taskId!)
  const item = a.work.item(taskId!)
  assert.deepEqual(item.followUps?.map((v) => v.target).sort(), ['U3', 'U4'])
  assert.equal(item.task.status, 'partial')
  assert.equal(http.calls, 0)
})

test('changes during an in-flight read collapse into one fresh read without advertising stale proof', async (t) => {
  const { readResource } = await import('../src/host/files/resources.ts')
  const a = await setup(t)
  const initial = a.pending()
  a.sheet.save({ online: true, progress: '待印' })
  const release = a.sheet.hold()
  const observed = new Set<string>()
  const off = a.db.subscribe((evt) => {
    if (evt.type !== 'changed') return
    const row = a.pending()
    if (row.state === 'ready' && row.proof) observed.add(readResource(a.db, row.proof).toString())
  })
  t.after(off)
  try {
    a.event(7, initial)
    await until(() => a.sheet.events().length === 2)
    assert.equal(a.pending().state, 'checking')
    a.sheet.save({ online: true, progress: '已下印' })
    for (const n of [8, 9, 8, 7, 9]) a.event(n, initial)
  } finally {
    release()
  }
  await until(() => a.pending().state === 'ready')
  assert.equal(a.pending().lastEvent, 9)
  assert.deepEqual(
    a.sheet.events().map((e) => e.name),
    ['sheet', 'sheet', 'sheet'],
  )
  assert.equal(observed.size, 1)
  assert.match([...observed][0]!, /已下印/)
  assert.doesNotMatch([...observed][0]!, /待印/)
  assert.equal(a.calls.length, 2)
})
