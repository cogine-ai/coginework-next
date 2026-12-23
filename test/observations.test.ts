import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { getCurrentTools } from '@earendil-works/pi-ai'
import {
  fauxProvider,
  fauxAssistantMessage as answer,
  fauxToolCall as call,
  type FauxResponseFactory,
} from '@earendil-works/pi-ai/providers/faux'
import { ConnectorPool, mcpConfig } from '../src/host/extensions/mcp.ts'
import { observe } from '../src/host/extensions/observations.ts'
import { coverage } from '../src/protocol/source.ts'
import { Work } from '../src/host/work.ts'
import { readResource } from '../src/host/files/resources.ts'
import { canRead } from '../src/host/files/artifacts.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { envelope } from '../src/protocol/commands.ts'
import { temp, until } from './helpers.ts'

test('observations distinguish references, returned fields, pagination and unavailable content', () => {
  assert.match(coverage(observe({ structuredContent: { id: 1 } })), /仅有引用.*未提供讨论/)
  assert.match(
    coverage(observe({ content: [{ type: 'resource_link', uri: 'test://task/1', name: '任务' }] })),
    /引用/,
  )
  assert.match(
    coverage(
      observe({ content: [{ type: 'resource', resource: { uri: 'test://task/1', text: '详情' } }] }),
    ),
    /正文字段/,
  )
  assert.equal(observe({ structuredContent: { id: 1, rows: [{ value: 92 }] } }).content, 'text')
  assert.equal(
    observe({ content: [{ type: 'text', text: '金额 92' }], structuredContent: { id: 1 } }).content,
    'text',
  )
  const record = observe({
    content: [{ type: 'text', text: '只读摘要' }],
    structuredContent: { data: { body: '报告', discussion: { items: [], hasMore: true } } },
  })
  assert.match(coverage(record), /正文字段.*本页讨论列表为空.*后续/)
  assert.match(record.body, /只读摘要[\s\S]*报告/)
  assert.match(coverage(observe({ structuredContent: { replies: [1] } })), /本页有讨论/)
  assert.match(
    coverage(observe({ content: [{ type: 'image', data: 'ignored' }] })),
    /未返回可读资料.*副本不完整/,
  )
  const oversized = observe({ content: [{ type: 'text', text: '测'.repeat(700000) }] })
  assert.ok(oversized.limited)
  assert.ok(Buffer.byteLength(oversized.body) <= 1900000)
  assert.doesNotMatch(oversized.body, /�/)
})

test('Pi reads a connector reference then continues inside the actual snapshot without a second remote fetch', async (t) => {
  const root = temp(t)
  const calls = join(root, 'calls')
  const config = mcpConfig.parse({
    id: 'tracker',
    description: '测试来源',
    transport: 'stdio',
    command: process.execPath,
    args: [resolve('test/fixtures/source-connector.mjs'), calls],
    allow: ['locate', 'read'],
    readOnly: ['locate', 'read'],
    enabled: true,
  })
  const pool = new ConnectorPool([config])
  const tools = await pool.list('tracker')
  await pool.close()
  writeFileSync(join(root, 'extensions.json'), JSON.stringify({ version: 1, mcp: [config] }))
  const db = new Store(root)
  const models = createModels(),
    faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  const work = new Work(db, catalogFor(models, 'faux/faux-1'))
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  const query = (name: string) =>
    answer(
      [
        call('mcp_call', {
          server: 'tracker',
          tool: name,
          version: tools.find((t) => t.name === name)!.version,
          parameters: '{}',
        }),
      ],
      { stopReason: 'toolUse' },
    )
  const output = (ctx: Parameters<FauxResponseFactory>[0]) =>
    ctx.messages
      .filter((m) => m.role === 'toolResult')
      .at(-1)
      ?.content.map((p) => (p.type === 'text' ? p.text : ''))
      .join('')
  const observed: string[] = []
  let offered = false
  faux.setResponses([
    query('locate'),
    (ctx) => {
      observed.push(output(ctx) ?? '')
      return query('read')
    },
    (ctx) => {
      const raw = output(ctx) ?? ''
      observed.push(raw)
      offered = !!getCurrentTools(ctx.messages).some((t) => t.name === 'read_material')
      const [, source, offset] = /source="([a-f0-9]+)"，offset=(\d+)/.exec(raw) ?? []
      return answer([call('read_material', { source: source ?? '', offset: Number(offset) })], {
        stopReason: 'toolUse',
      })
    },
    (ctx) => {
      const result = output(ctx) ?? ''
      observed.push(result)
      return answer(result.includes('K9-417') ? '已核对 K9-417' : '无法读取')
    },
  ])
  const taskId = work.dispatch(
    localOwner,
    envelope(db.identity, { kind: 'task.start', agentId: 'default', text: '查当前正文和讨论' }),
  ).taskId!
  await until(() => !work.item(taskId).task.active)
  const turn = work.item(taskId).turns[0]!
  assert.equal(turn.status, 'done', turn.error)
  assert.match(observed[0]!, /仅有引用/)
  assert.match(observed[1]!, /本页讨论列表为空.*后续/)
  assert.doesNotMatch(observed[1]!, /K9-417/)
  assert.equal(offered, true)
  assert.match(turn.reply, /K9-417/)
  assert.equal(readFileSync(calls, 'utf8'), 'locate\nread\n')
  assert.equal(turn.sources?.length, 2)
  const source = turn.sources![1]!
  assert.match(readResource(db, source.resource).toString(), /净额 7,560 元/)
  const fork = work.dispatch(
    localOwner,
    envelope(db.identity, { kind: 'task.branch', taskId, fromTurn: turn.id, mode: 'fork' }),
  ).taskId!
  assert.ok(canRead(db, fork, source.resource.id))
  assert.equal(work.item(fork).turns[0]!.sources?.[1]!.resource.hash, source.resource.hash)
})
