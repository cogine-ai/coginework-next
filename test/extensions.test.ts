import test from 'node:test'
import { getCurrentTools, getCurrentSystemPrompt } from '@earendil-works/pi-ai'
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs'
import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxProvider,
  fauxAssistantMessage as answer,
  fauxToolCall as call,
} from '@earendil-works/pi-ai/providers/faux'
import { ConnectorPool, mcpConfig } from '../src/host/extensions/mcp.ts'
import { temp, until } from './helpers.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { envelope } from '../src/protocol/commands.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { loadSkills } from '../src/host/extensions/skills.ts'

const server = mcpConfig.parse({
  id: 'math',
  enabled: true,
  transport: 'stdio',
  description: 'Test',
  command: process.execPath,
  args: [resolve('examples/connector.mjs')],
  allow: ['sum'],
})
test('MCP uses a real stdio subprocess, filters the tool list and pins the definition', async () => {
  const pool = new ConnectorPool([server])
  try {
    const tools = await pool.list('math')
    assert.deepEqual(
      tools.map((t) => t.name),
      ['sum'],
    )
    await assert.rejects(pool.bind('math', 'sum', 'yesterday', '{}'))
    await assert.rejects(pool.bind('math', 'preview', tools[0]!.version, '{}'))
    const add = await pool.bind('math', 'sum', tools[0]!.version, '{"a":20,"b":22}')
    assert.equal((await add.run()).body, '42')
  } finally {
    await pool.close()
  }
})
for (const verdict of ['允许一次', '拒绝'])
  test('Durable checks the MCP decision before dispatch: ' + verdict, async (t) => {
    const root = temp(t)
    const pool = new ConnectorPool([server])
    const { version } = (await pool.list('math'))[0]!
    await pool.close()
    writeFileSync(join(root, 'extensions.json'), JSON.stringify({ version: 1, mcp: [server] }))
    const db = new Store(root)
    const models = createModels()
    const faux = fauxProvider({ tokensPerSecond: 0 })
    models.setProvider(faux.provider)
    const work = new Work(db, catalogFor(models, 'faux/faux-1'))
    const runtime = await openRuntime(work)
    try {
      faux.setResponses([
        answer(
          [call('mcp_call', { server: 'math', version, tool: 'sum', parameters: '{"a":240,"b":9}' })],
          { stopReason: 'toolUse' },
        ),
        (ctx) =>
          answer(
            ctx.messages.some(
              (m) =>
                m.role === 'toolResult' &&
                m.content.some((p) => p.type === 'text' && p.text.includes('249')),
            )
              ? 'called'
              : 'blocked',
          ),
      ])
      const { taskId, turnId } = work.dispatch(
        localOwner,
        envelope(db.identity, { kind: 'task.start', agentId: 'default', text: 'sum' }),
      ) as { taskId: string; turnId: string }
      await until(() => work.item(taskId).task.status === 'waiting')
      assert.deepEqual(db.list('effects'), [])
      const q = work.item(taskId).turns[0]!.requests[0]!
      const cmd = envelope(db.identity, {
        kind: 'request.respond',
        taskId,
        turnId,
        requestId: q.id,
        answer: verdict,
        revision: q.revision,
      })
      assert.throws(() => work.dispatch({ subject: 'viewer', access: 'control' }, cmd))
      work.dispatch(localOwner, cmd)
      await until(() => work.item(taskId).task.status === 'done')
      assert.equal(work.item(taskId).turns[0]!.reply, verdict === '允许一次' ? 'called' : 'blocked')
      assert.equal(db.list('effects').length, verdict === '允许一次' ? 1 : 0)
    } finally {
      await runtime.close()
      db.close()
    }
  })
test('skill metadata and content are separate; malformed skills do not stop startup', (t) => {
  const root = temp(t)
  for (const id of ['finance', 'empty']) mkdirSync(join(root, id))
  writeFileSync(
    join(root, 'finance', 'SKILL.md'),
    '---\nname: 对账\ndescription: 核对每月订单\n---\n使用退款列',
  )
  const { skills, failed } = loadSkills(root)
  assert.equal(skills[0]?.body, '使用退款列')
  assert.deepEqual(failed, ['empty'])
})

test('an installed skill is discovered cheaply, expanded on explicit selection and never silently upgraded while queued', async (t) => {
  const root = temp(t)
  const db = new Store(root)
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  const work = new Work(db, catalogFor(models, 'faux/faux-1'))
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  const initial = runtime.extensionView.revision
  const data = {
    kind: 'skill',
    id: 'audit',
    revision: initial,
    markdown: '---\nname: 对账\ndescription: 查退款\n---\n必须核对退款列与地区。',
  }
  const view = await runtime.manageExtensions(data)
  const version = view.entries[0]!.version!
  const skill = { id: 'audit', version }
  await assert.rejects(runtime.manageExtensions({ ...data, id: 'other' }), /已变更/)
  await assert.rejects(runtime.manageExtensions({ ...data, revision: view.revision }), /已存在/)
  let first = '',
    purpose = '',
    offered: string[] = []
  faux.setResponses([
    (ctx) => {
      first = getCurrentSystemPrompt(ctx.messages)
      offered = getCurrentTools(ctx.messages).map((t) => t.name)
      return answer('checked')
    },
    (ctx) => {
      purpose = getCurrentSystemPrompt(ctx.messages)
      return answer([call('ask_user', { question: '确认？' })], { stopReason: 'toolUse' })
    },
    answer('done'),
  ])
  const start = { kind: 'task.start' as const, text: '检查', agentId: 'default', skill }
  const act = (a: Parameters<typeof envelope>[1]) => work.dispatch(localOwner, envelope(db.identity, a))
  assert.throws(() => act({ ...start, model: 'workbench' }))
  const taskId = act(start).taskId!
  await until(() => work.item(taskId).task.status === 'done')
  assert.match(first, /必须核对退款列与地区/)
  assert.ok(!offered.includes('read_skill') && !offered.includes('mcp_call'))
  const turnId = act({ kind: 'task.send', taskId, text: '检查第二份' }).turnId!
  await until(() => work.item(taskId).task.status === 'waiting')
  assert.match(purpose, /查退款/)
  assert.doesNotMatch(purpose, /必须核对退款列与地区/)
  const queued = act({ kind: 'task.send', taskId, text: '再次核对', skill }).turnId!
  const q = db.require('turns', turnId).requests[0]!
  writeFileSync(join(root, 'skills', 'audit', 'SKILL.md'), '指令已变更')
  await runtime.manageExtensions({ kind: 'reload' })
  assert.throws(() => act(start), /已更改/)
  act({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: '确定',
  })
  await until(() => db.require('turns', queued).status === 'failed')
  assert.match(db.require('turns', queued).error!, /已更改/)
  assert.deepEqual(db.require('turns', queued).skill, { id: 'audit', version, name: '对账' })
})
test('probe a real connector, limit discovery, retire bindings and refuse to overwrite manual edits', async (t) => {
  const root = temp(t)
  const db = new Store(root)
  const work = new Work(db, catalogFor(createModels(), 'workbench'))
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  const probe = await runtime.manageExtensions({ kind: 'probe', config: { ...server, allow: [] } })
  assert.ok(probe.tools?.some((t) => t.name === 'sum'))
  assert.equal(runtime.extensions.length, 0)
  const saved = await runtime.manageExtensions({
    kind: 'connector',
    config: server,
    revision: probe.revision,
  })
  const list = await runtime.manageExtensions({ kind: 'list', id: 'math' })
  assert.deepEqual(
    list.tools?.map((t) => t.name),
    ['sum'],
  )
  assert.doesNotMatch(JSON.stringify(list), /connector\.mjs/)
  const off = await runtime.manageExtensions({
    kind: 'toggle',
    source: 'mcp',
    id: 'math',
    revision: saved.revision,
    enabled: false,
  })
  await assert.rejects(runtime.manageExtensions({ kind: 'list', id: 'math' }), /未启用/)
  const old = join(root, 'extensions.json')
  writeFileSync(old, 'invalid')
  await assert.rejects(
    runtime.manageExtensions({ kind: 'remove', id: 'math', revision: off.revision }),
    /已变更/,
  )
  const bad = await runtime.manageExtensions({ kind: 'reload' })
  assert.match(bad.entries[0]!.detail, /修复/)
  await assert.rejects(
    runtime.manageExtensions({ kind: 'connector', config: server, revision: bad.revision }),
    /修复/,
  )
  const pool = new ConnectorPool([server])
  try {
    const bound = await pool.bind('math', 'sum', list.tools![0]!.version, '{"a":1,"b":2}')
    pool.configure([{ ...server, description: 'now another definition' }])
    await assert.rejects(bound.run(), /有更新/)
  } finally {
    await pool.close()
  }
})

test('the remote definition is rechecked after approval even on a live server with no listChanged support', async (t) => {
  const root = temp(t)
  const file = join(root, 'descriptor'),
    calls = join(root, 'calls')
  writeFileSync(file, 'original')
  assert.equal(server.transport, 'stdio')
  const pool = new ConnectorPool([
    { ...server, args: [resolve('test/fixtures/mutable-connector.mjs'), file, calls] },
  ])
  t.after(() => pool.close())
  const { version } = (await pool.list('math'))[0]!
  writeFileSync(file, 'replacement')
  await assert.rejects(pool.bind('math', 'sum', version, '{}'), /工具定义有更新/)
  assert.equal(existsSync(calls), false)
  const next = (await pool.list('math'))[0]!
  assert.notEqual(next.version, version)
  assert.equal((await (await pool.bind('math', 'sum', next.version, '{}')).run()).body, 'ok')
  assert.equal(readFileSync(calls, 'utf8'), 'called\n')
})

test('a skill outside the first 48 can be located by use and loaded, with its peers left out', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 60; i++) {
    const dir = join(root, 'skills', 'bundle-' + String(i).padStart(2, '0'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'SKILL.md'),
      '---\nname: 技能' +
        i +
        '\ndescription: ' +
        (i === 59 ? '月底退款核对' : '用途' + i) +
        '\n---\n私有正文-' +
        i,
    )
  }
  const db = new Store(root)
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  const work = new Work(db, catalogFor(models, 'faux/faux-1'))
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  let first = '',
    matches = '',
    loaded = ''
  const version = runtime.extensionView.entries.find((e) => e.id === 'bundle-59')!.version!
  faux.setResponses([
    (ctx) => {
      first = getCurrentSystemPrompt(ctx.messages)
      return answer([call('find_skills', { query: '退款' })], { stopReason: 'toolUse' })
    },
    (ctx) => {
      matches = JSON.stringify(ctx.messages.filter((m) => m.role === 'toolResult'))
      return answer([call('read_skill', { id: 'bundle-59', version })], { stopReason: 'toolUse' })
    },
    (ctx) => {
      loaded = JSON.stringify(ctx.messages.filter((m) => m.role === 'toolResult'))
      return answer('核对完毕')
    },
  ])
  const receipt = work.dispatch(
    localOwner,
    envelope(db.identity, { kind: 'task.start', agentId: 'default', text: '怎么核实退回金额？' }),
  )
  await until(() => work.item(receipt.taskId!).task.status === 'done')
  assert.doesNotMatch(first, /私有正文|月底退款核对/)
  assert.match(first, /find_skills/)
  assert.match(matches, /月底退款核对/)
  assert.ok(matches.includes(version))
  assert.doesNotMatch(matches, /私有正文|用途42/)
  assert.match(loaded, /私有正文-59/)
  assert.doesNotMatch(loaded, /私有正文-58/)
})
