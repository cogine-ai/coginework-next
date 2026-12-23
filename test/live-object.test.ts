import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import { publisher } from '../src/host/files/publications.ts'
import { temp, until } from './helpers.ts'
import type { Turn } from '../src/protocol/views.ts'

const read = (source: string, snapshot?: boolean) => ({
  tool: 'read_material',
  args: { source, snapshot },
})
const change = (target: string, before: string, after: string) => ({
  tool: 'edit_document',
  args: { target, edits: [{ before, after }] },
})
const overclaim = { text: '已经直接写回原件。' }

test('a follow-up after confirmation and restart targets the coworker’s current file, never the homonymous result', async (t) => {
  const root = temp(t),
    name = 'bench.json',
    path = join(root, name)
  writeFileSync(path, '{"length":35,"stamp":"v0"}\n')
  const a = await agent(
    t,
    (_, i) =>
      [
        read(name),
        change(name, '35', '37'),
        overclaim,
        read(name),
        change(name, '53', '41'),
        overclaim,
      ][i] ?? overclaim,
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, root).id],
    text: '直接修改 bench.json，长度改为37。',
  }).taskId!
  const publish = publisher(a.work)
  t.after(() => publish.close())
  async function apply(turn: Turn) {
    assert.equal(turn.outcome?.state, 'partial')
    assert.doesNotMatch(turn.reply, /已经直接写回/)
    const sourceId = turn.originals![0]!.source!.id
    const { token } = a.work.previewOriginal(taskId, turn.id, sourceId)
    const cmd = a.send({ kind: 'original.commit', taskId, turnId: turn.id, sourceId, preview: token })
    await publish.settle(cmd.publicationId!)
    assert.equal(a.work.item(taskId).task.outcome?.originals?.[0]?.stage, 'applied')
  }
  const one = await a.result(taskId)
  await apply(one)
  await a.restart()
  const latest = '{"length":53,"stamp":"new","slot":7}\n'
  writeFileSync(path, latest)
  a.send({ kind: 'task.send', taskId, text: '工友刚换过数据，把长度调为41，还是改同一份原件。' })
  const next = await a.result(taskId)
  assert.equal(readFileSync(path, 'utf8'), latest)
  assert.notEqual(next.originals?.[0]?.artifactId, one.originals?.[0]?.artifactId)
  await apply(next)
  assert.equal(readFileSync(path, 'utf8'), latest.replace('53', '41'))
})

test('explicit snapshots and live evidence can be read together without mutating the historic id', async (t) => {
  const root = temp(t),
    name = 'shore.txt',
    path = join(root, name)
  writeFileSync(path, '10:15')
  let prior = ''
  const a = await agent(
    t,
    (_, i) =>
      [read(name), { text: '10:15' }, read(prior, true), read(prior), { text: '11:55' }][i] ?? {
        text: '11:55',
      },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, root).id],
    text: '读一下 shore.txt',
  }).taskId!
  prior = (await a.result(taskId)).steps[0]!.reading!.resource.id
  writeFileSync(path, '11:55')
  a.send({ kind: 'task.send', taskId, text: '先读旧版，再看刚更新后的最新时间。' })
  const turn = await a.result(taskId)
  assert.equal(turn.steps[0]?.reading?.resource.id, prior)
  assert.notEqual(turn.steps[1]?.reading?.resource.id, prior)
  assert.match(turn.steps[1]!.summary, /11:55/)
  assert.equal(turn.outcome?.state, 'replied')
  writeFileSync(path, '12:00')
  a.send({ kind: 'task.send', taskId, text: '又换版了，请重新核对当前文件。' })
  const end = await a.result(taskId)
  assert.equal(end.outcome?.state, 'partial')
  assert.match(end.reply, /换版/)
})

test('no directory or matching write proof means a claim is not a delivery', async (t) => {
  const a = await agent(t, () => overclaim)
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请接着改这份原件，直接写回。',
  }).taskId!
  const turn = await a.result(taskId)
  assert.equal(turn.outcome?.state, 'partial')
  assert.doesNotMatch(turn.reply, /已经直接写回/)
  assert.match(turn.outcome!.remaining[0]!.detail, /尚未连接/)
})

test('two matching roots wait for a concrete choice and reopen that path at answer time', async (t) => {
  const left = temp(t),
    right = temp(t),
    name = 'clock.txt'
  for (const folder of [left, right]) writeFileSync(join(folder, name), 'noon')
  const a = await agent(
    t,
    (_, i) => [read(name), change(name, 'late', 'soon'), overclaim][i] ?? overclaim,
  )
  const roots = [left, right].map((d) => connectRoot(a.db, d).id)
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    text: '修改 clock.txt 原件，把时间改为 soon。',
    agentId: 'default',
    roots,
  })
  await until(() => a.work.item(taskId!).task.status === 'waiting')
  const pending = a.work.item(taskId!).turns[0]!.requests[0]!
  assert.equal(pending.originalSelection?.length, 2)
  assert.equal(a.calls.length, 0)
  await a.restart()
  assert.equal(a.calls.length, 0)
  writeFileSync(join(right, name), 'late')
  const answer = {
    kind: 'request.respond',
    requestId: pending.id,
    revision: pending.revision,
    taskId: taskId!,
    turnId: turnId!,
    answer: '9',
  } as const
  assert.throws(() => a.send(answer), /请选择|选择/)
  a.send({ ...answer, answer: '2' })
  const next = await a.result(taskId!)
  assert.equal(next.originals?.[0]?.source?.rootId, roots[1])
  assert.equal(next.originals?.[0]?.stage, 'draft')
  assert.equal(readFileSync(join(right, name), 'utf8'), 'late')
  assert.equal(readFileSync(join(left, name), 'utf8'), 'noon')
})

test('one changed reference ends blind lookup, exposes the version and accepts a new reviewed skill', async (t) => {
  let reloaded = false
  const id = 'measure',
    path = 'references/units.md'
  const a = await agent(t, (_, i) =>
    reloaded && i > 2 ? { text: '采用千瓦' } : { tool: 'read_skill', args: { path, offset: i % 2 } },
  )
  const view = await a.runtime.manageExtensions({
    kind: 'skill',
    id,
    markdown: '读取 [单位表](references/units.md)。',
    documents: [{ path, text: '采用瓦' }],
    revision: a.runtime.extensionView.revision,
  })
  const version = view.entries.find((e) => e.id === id)!.version!
  writeFileSync(join(a.db.root, 'skills', id, path), '采用千瓦')
  const taskId = a.send({
    kind: 'task.start',
    text: '按单位表查核功率单位。',
    agentId: 'default',
    skill: { id, version },
  }).taskId!
  const first = await a.result(taskId)
  assert.equal(first.outcome?.state, 'partial')
  assert.equal(first.steps.filter((s) => s.name === 'read_skill').length, 1)
  assert.equal(first.changedSkill?.path, path)
  const next = await a.runtime.manageExtensions({ kind: 'reload' })
  const current = next.entries.find((e) => e.id === id)!.version!
  assert.notEqual(current, version)
  reloaded = true
  a.send({
    kind: 'task.send',
    taskId,
    continueFrom: first.id,
    text: '按新版核对',
    skill: { id, version: current },
  })
  const end = await a.result(taskId)
  assert.equal(end.skill?.version, current)
  assert.match(end.steps[0]!.summary, /千瓦/)
  assert.equal(end.outcome?.state, 'replied')
})
