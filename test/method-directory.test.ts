import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readdirSync, readFileSync, writeFileSync, renameSync, symlinkSync } from 'node:fs'
import { readMethodDirectory, writeMethodDirectory } from '../src/host/files/method-directory.ts'
import { guide, guideFiles, toGuide, resolveGuide, type Guide } from '../src/protocol/method-guide.ts'
import { prepareGuide, sharedMethod } from '../src/host/sharing.ts'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import type { Extension, Method } from '../src/protocol/views.ts'
import { attach } from '../src/host/files/resources.ts'
const dispatch = () => readMethodDirectory('examples/dispatch')
const receive = (guide: Guide) => ({
  kind: 'method.import' as const,
  agentId: 'default',
  guide,
  bindings: [],
})
const offline = () => ({ text: '不应调用模型' })
test('example checks use delivered bytes, report a counterexample and never constrain replacement inputs', async (t) => {
  const a = await agent(t, offline)
  const good = dispatch()
  const bad = dispatch()
  bad.example.verify!.table![4]![2] = '888'
  for (const g of [good, bad]) {
    const methodId = a.send(receive(g)).entityId!
    const trial = await a.result(a.send({ kind: 'method.example', methodId, revision: 1 }).taskId!)
    assert.equal(trial.status, 'done')
    assert.equal(trial.outcome?.state, g === good ? 'delivered' : 'partial')
    assert.equal(trial.example?.results?.[1]?.passed, g === good)
    assert.match(trial.reply, /全部记录 \| 4 \| 21/)
    if (g === bad) {
      assert.match(trial.example!.results![1]!.text, /第 5 行.*888.*21/)
      assert.doesNotMatch(trial.reply, /888/)
    }
    await a.restart()
    const files = [
      attach(
        a.db,
        '新材料.csv',
        Buffer.from('破损,取货点,状态,箱数\n2,北城,确认,32\n0,北城,确认中,10\n'),
      ).id,
    ]
    const next = await a.result(
      a.send({ kind: 'task.start', agentId: 'default', methodId, model: 'workbench', text: '', files })
        .taskId!,
    )
    assert.equal(next.outcome?.state, 'delivered')
    assert.equal(next.example, undefined)
    assert.match(next.reply, /北城 \| 1 \| 30/)
    assert.doesNotMatch(next.reply, /888|松桥|溪口/)
  }
  assert.equal(a.calls.length, 0)
})
test('import is explicit. No device binding, local task, private history, side file, endpoint or connector config is exported', async (t) => {
  const dir = join(temp(t), 'd')
  const g = dispatch()
  const local = {
    ...g,
    id: 'private-code',
    enabled: true,
    agentId: 'private-agent',
    sourceTask: 'private-name',
    revision: 4,
    updated: 0,
    guide: {
      requires: g.requires,
      bindings: [{ id: 'dispatch', local: 'internal', source: 'mcp' as const }],
      exampleId: 'priv-ex',
      from: 3,
    },
  } satisfies Method
  const out = toGuide(local, g.example, g.requires)
  writeMethodDirectory(dir, out)
  writeFileSync(join(dir, 'private-name.txt'), 'not declared')
  writeFileSync(join(dir, 'example', 'mybook.csv'), 'not declared')
  const seen = readMethodDirectory(dir)
  assert.equal(seen.revision, 4)
  assert.deepEqual(guideFiles(seen), guideFiles(out))
  assert.doesNotMatch(JSON.stringify(seen), /priv-|private-|internal|not declared/)
  assert.throws(() => writeMethodDirectory(dir, out), /全新/)
  assert.equal(readFileSync(join(dir, 'private-name.txt'), 'utf8'), 'not declared')
  assert.equal(readdirSync(dir).length, 5)
  for (const instructions of [
    '/Users/example/project/list',
    'api_key=DEMO_VALUE_ONLY',
    'http://127.0.0.1:9576',
    'D:\\work\\local',
  ]) {
    assert.throws(() => toGuide({ ...local, instructions }, g.example, g.requires), /私有信息/)
  }
  assert.equal(guide.safeParse({ ...g, history: 'not declared' }).success, false)
  assert.equal(
    guide.safeParse({ ...g, example: { ...g.example, material: { name: '../secret', text: 'x' } } })
      .success,
    false,
  )
  if (process.platform !== 'win32') {
    renameSync(join(dir, 'METHOD.md'), join(dir, 'instructions'))
    symlinkSync(join(dir, 'instructions'), join(dir, 'METHOD.md'))
    assert.throws(() => readMethodDirectory(dir), /公开文本/)
  }
})
test('method maps required capabilities by type, actual tool and version. Rebinding is an explicit new revision', async (t) => {
  const agentApp = await agent(t, () => ({ text: '整理完成。' }))
  const { db, work, send } = agentApp
  const g: Guide = {
    format: 1,
    name: '读图',
    instructions: '按规范处理。',
    description: '展览',
    revision: 7,
    requires: [
      { source: 'skill', id: 'map', purpose: '检查点位' },
      { source: 'mcp', id: 'pins', purpose: '读取当前点位', tools: ['list_places'] },
      { source: 'plugin', id: 'legend', purpose: '配色', optional: true },
    ],
    example: { checks: '检查来源', prompt: '查看点位' },
  }
  const item = (source: Extension['source'], id: string, tools?: string[]): Extension => ({
    source,
    id,
    name: id,
    version: '1234567890123456',
    detail: '',
    available: true,
    tools,
  })
  work.extensions = [
    item('skill', 'map'),
    item('plugin', 'pins', ['list_places']),
    item('mcp', 'places', ['get']),
  ]
  work.skills.set('map', { version: '1234567890123456', name: '地图规范' })
  const map = { id: 'pins', source: 'mcp' as const, local: 'places' }
  assert.throws(() => send(receive(g)), /尚未接入/)
  assert.throws(() => send({ ...receive(g), bindings: [map] }), /缺少工具 list_places/)
  assert.equal(db.list('examples').length, 0)
  work.extensions[2]!.tools = ['list_places']
  const methodId = send({ ...receive(g), bindings: [map] }).entityId!
  const id = send({ kind: 'task.start', agentId: 'default', text: '列出说明。', methodId }).taskId!
  const turn = await agentApp.result(id)
  assert.equal(turn.skill?.id, 'map')
  const method = db.require('methods', methodId)
  assert.equal(prepareGuide(work, method, turn)?.length, 2)
  assert.doesNotMatch(JSON.stringify(sharedMethod(db, methodId, 1)), /"places"|1234567890123456/)
  work.extensions[2]!.version = '2222222222222222'
  assert.throws(
    () => send({ kind: 'task.start', agentId: 'default', text: '继续。', methodId }),
    /版本已不同/,
  )
  const changed = send({ kind: 'method.bind', methodId, revision: 1, bindings: [map] })
  assert.equal(changed.revision, 2)
  assert.throws(() => sharedMethod(db, methodId, 1), /已更新/)
  assert.equal(sharedMethod(db, methodId, 2).revision, 2)
  assert.match(
    resolveGuide([{ ...g.requires[0]!, version: 'replaced' }], [], work.extensions)[0]!.reason,
    /不同/,
  )
})
