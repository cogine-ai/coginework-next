import { connectRoot } from '../src/host/files/resources.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { temp } from './helpers.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { until } from './helpers.ts'
import { prepareReview, reviewResult } from '../src/host/runtime/review.ts'
import { recallTurns } from '../src/host/search.ts'
import { attach } from '../src/host/files/resources.ts'

test('review and recall retain selections, separating proposal from fact across restart', async (t) => {
  const app = await agent(t, (_, i) =>
    i === 0
      ? {
          tool: 'ask_user',
          args: {
            question: '选哪个版本？',
            fields: [
              { prompt: '我预计花费 5100，请选版型', choices: ['棉', '麻'] },
              { prompt: '绣字', choices: [] },
            ],
          },
        }
      : { text: '选择棉。' },
  )
  const file = attach(app.db, 'cuts.txt', Buffer.from('棉样 27 元，麻样 45 元。'))
  const { taskId: id, turnId: turn } = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '向我确认版型和绣字。',
    files: [file.id],
  })
  const taskId = id!,
    turnId = turn!
  const q = await until(() => app.work.item(taskId).turns[0]?.requests[0])
  await app.restart()
  app.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: [['麻'], ['晓风霁月']],
  })
  const done = await app.result(taskId)
  const packet = await prepareReview(app.db, done, done.reply, 32000)
  assert.ok('input' in packet)
  const selection = packet.sources.find((s) => s.text === '麻')
  assert.ok(selection, packet.input)
  assert.doesNotMatch(packet.input, /5100/)
  assert.match(packet.input, /晓风霁月/)
  assert.equal(recallTurns(app.db, taskId, '晓风霁月')[0]?.id, turnId)
  assert.equal(recallTurns(app.db, taskId, '5100').length, 0)
  const finding = reviewResult(
    app.db,
    packet,
    JSON.stringify({
      verdict: 'contradiction',
      source: selection.id,
      quote: '麻',
      claim: '选择棉',
      reason: '漏掉最终决定',
    }),
  )
  assert.equal(finding.status, 'contradiction')
  assert.match(finding.evidence!.name, /用户/)
  const other = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '单独核实价格',
    files: [file.id],
  })
  const independent = await prepareReview(app.db, await app.result(other.taskId!), '棉样 27 元', 32000)
  assert.ok('input' in independent)
  assert.doesNotMatch(independent.input, /晓风霁月/)
})
test('current notes survive old arrivals and editing, long originals are retrievable and only a person can resolve', async (t) => {
  let artifactId = '',
    noteId = ''
  const app = await agent(
    t,
    (_, i) =>
      [
        { tool: 'write_document', args: { name: 'museum.md', body: '# 展件\n北墙\n西墙' } },
        { text: '初版已交。' },
        { tool: 'recall', args: { artifactId, version: 2 } },
        { tool: 'read_material', args: { source: artifactId } },
        {
          tool: 'edit_document',
          args: { artifactId, version: 2, edits: [{ before: '北墙', after: '南墙' }] },
        },
        {
          tool: 'respond_notes',
          args: {
            artifactId,
            version: 3,
            responses: [{ noteId, state: 'addressed', reason: '已经换到南侧' }],
          },
        },
        { text: '请确认新稿。' },
      ][i] ?? { text: '结束。' },
  )
  const taskId = app.send({ kind: 'task.start', agentId: 'default', text: '请生成 museum.md' }).taskId!
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  const base = { taskId, artifactId }
  app.send({ kind: 'artifact.edit', ...base, version: 1, text: '# 北厅\n北墙\n西墙' })
  const note = (text: string, version = 2) =>
    app.send({ kind: 'artifact.note', ...base, version, anchor: '墙面', text }).entityId!
  noteId = note('换到南侧')
  for (const text of ['高 3 米', '避开反光', '居中对齐', '确认标识']) note(text)
  note('位置'.repeat(120) + '漫射光')
  for (let j = 0; j < 4; j++) note('上个版本记录-' + j, 1)
  await app.restart()
  app.send({ kind: 'task.send', taskId, text: '请按新版批注修改位置并记录处理意见。' })
  const done = await app.result(taskId)
  const context = JSON.stringify(app.calls[2]!.messages)
  for (const value of ['高 3 米', '避开反光', '居中对齐', '确认标识', '换到南侧'])
    assert.ok(context.includes(value))
  assert.match(JSON.stringify(app.calls[3]!.messages), /漫射光/)
  const file = () => app.db.require('artifacts', artifactId)
  assert.equal(file().version, 3, JSON.stringify(done.steps))
  assert.equal(file().notes[0]?.response?.state, 'addressed', JSON.stringify(done.steps))
  assert.equal(file().notes[0]?.resolved, undefined)
  const packet = await prepareReview(app.db, done, done.reply, 32000)
  assert.ok('input' in packet)
  assert.match(packet.input, /换到南侧/)
  const resolve = { kind: 'artifact.resolve', ...base, version: 3, noteId, resolved: true } as const
  assert.throws(() => app.send({ ...resolve, version: 2 }), /更新/)
  app.send(resolve)
  assert.equal(file().notes[0]?.resolved?.version, 3)
  assert.equal(file().notes[1]?.resolved, undefined)
  assert.equal(
    reviewResult(
      app.db,
      packet,
      JSON.stringify({ verdict: 'passed', source: 'S1', quote: '换到南侧', reason: '已采纳' }),
    ).status,
    'inconclusive',
  )
  app.send({ ...resolve, resolved: false })
  assert.equal(file().notes[0]?.resolved, undefined)
})

test('a human answer retains the conditions it was offered under when the source changes during a restart', async (t) => {
  const dir = temp(t)
  const path = join(dir, 'quote.txt')
  writeFileSync(path, '山胡桃 21 元')
  const app = await agent(
    t,
    (_, i) =>
      [
        { tool: 'read_material', args: { source: 'quote.txt' } },
        { tool: 'ask_user', args: { question: '是否选择山胡桃？' } },
        { tool: 'read_material', args: { source: 'quote.txt' } },
        { tool: 'ask_user', args: { question: '报价调为 39 元，仍选择山胡桃吗？' } },
        { text: '选择松木。' },
      ][i] ?? { text: '结束' },
  )
  const { taskId: id, turnId: turn } = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '根据 quote.txt 的实时价格等我确认木材。',
  })
  const taskId = id!,
    turnId = turn!
  const first = await until(() => app.work.item(taskId).turns[0]?.requests[0])
  assert.equal(first.basis?.materials[0]?.name, 'quote.txt')
  await app.restart()
  writeFileSync(path, '山胡桃 39 元，松木 22 元')
  app.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: first.id,
    revision: 0,
    answer: '山胡桃',
  })
  const second = await until(() => app.work.item(taskId).turns[0]?.requests[1])
  assert.notEqual(first.basis?.materials[0]?.hash, second.basis?.materials[0]?.hash)
  assert.match(JSON.stringify(app.calls[2]!.messages), /quote\.txt 已换版/)
  app.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: second.id,
    revision: 0,
    answer: '松木',
  })
  const done = await app.result(taskId)
  assert.deepEqual(done.requests[0]?.basis?.changed, ['quote.txt 已换版'])
  assert.equal(done.requests[1]?.basis?.changed, undefined)
  const packet = await prepareReview(app.db, done, done.reply, 32000)
  assert.ok('input' in packet)
  assert.match(packet.input, /changedSinceQuestion/)
  assert.match(packet.input, /松木/)
})

test('notes written while the agent waits are visible on resume after restart, with the latest resolution', async (t) => {
  const app = await agent(t, (req, i) => {
    if (!i) return { tool: 'write_document', args: { name: 'sign.txt', body: '南侧入口' } }
    if (i === 1) return { text: '已保存' }
    if (i === 2) return { tool: 'ask_user', args: { question: '何时开门？' } }
    const history = JSON.stringify(req.messages)
    return {
      text:
        history.includes('新增入口编号 F-305') &&
        history.includes('已确认 v1') &&
        history.includes('七点')
          ? '七点 · F-305'
          : '缺少改动',
    }
  })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '先写一份 sign.txt。',
  }).taskId!
  await app.result(taskId)
  const artifactId = app.work.item(taskId).artifacts[0]!.id
  const turnId = app.send({
    kind: 'task.send',
    taskId,
    text: '先问我开门时间，然后把最新批注跟时间一起写在答复里。',
  }).turnId!
  const q = await until(() => app.work.item(taskId).turns.at(-1)?.requests[0])
  const base = { taskId, artifactId, version: 1 }
  const noteId = app.send({
    kind: 'artifact.note',
    ...base,
    text: '旧版入口编号',
    anchor: '入口',
  }).entityId!
  app.send({ kind: 'artifact.resolve', ...base, noteId, resolved: true })
  app.send({ kind: 'artifact.note', ...base, text: '新增入口编号 F-305', anchor: '入口' })
  await app.restart()
  app.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: '七点',
  })
  const turn = await app.result(taskId)
  assert.equal(turn.reply, '七点 · F-305', JSON.stringify(app.calls.at(-1)?.messages))
})

test('a new output after a choice asks for creation, and missing bytes cannot receive a passing review', async (t) => {
  const a = await agent(t, (_, i) => {
    if (!i) return { tool: 'ask_user', args: { question: '希望几件？' } }
    return { text: '填了 12 件。' }
  })
  const sample = attach(a.db, 'plan.txt', Buffer.from('可备 12 件。'))
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '等我确认后把件数写到 quantity.txt。',
    files: [sample.id],
    review: true,
  })
  const q = await until(() => a.work.item(taskId!).turns[0]?.requests[0])
  a.send({
    kind: 'request.respond',
    requestId: q.id,
    revision: q.revision,
    taskId: taskId!,
    turnId: turnId!,
    answer: '12 件',
  })
  const row = await a.result(taskId!)
  const first = JSON.stringify(a.calls[0]!.messages)
  assert.match(first, /新建成果/)
  assert.doesNotMatch(first, /勿另建同名稿/)
  assert.equal(row.review?.status, 'inconclusive')
  assert.match(row.review!.reason!, /quantity\.txt/)
  assert.equal(a.calls.length, 3)
  assert.equal(a.work.item(taskId!).artifacts.length, 0)
})
