import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { publisher } from '../src/host/files/publications.ts'
import { taskNotifications } from '../web/state/notifications.ts'
import { outcomeNotice } from '../src/protocol/outcome.ts'
import { connectRoot, stash } from '../src/host/files/resources.ts'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'

const original = '\uFEFF# 白塔\r\n巡场 16:05\r\n\r\n负责人 今夏\r\n应急电话 163\r\n'
const proposed = '# 白塔\n巡场 16:10\n\n负责人 今夏\n应急电话 163'
const name = '巡场.md'
const relative = '值守/' + name

async function propose(
  t: TestContext,
  text = '按审批调整「值守/巡场.md」原件的时间，直接写回原文件，不接受副本。',
) {
  const a = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'read_material', args: { source: relative } }
    if (i === 1) return { tool: 'write_document', args: { name, body: proposed } }
    return { text: '改稿已备好。' }
  })
  const path = temp(t)
  mkdirSync(join(path, '值守'))
  const file = join(path, relative)
  writeFileSync(file, original, { mode: 0o640 })
  const root = connectRoot(a.db, path)
  const taskId = a.send({ kind: 'task.start', text, agentId: 'default', roots: [root.id] }).taskId!
  const turn = await a.result(taskId)
  const item = () => a.work.item(taskId)
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(item().artifacts[0]?.name, name)
  return { ...a, turn, root, file, item, taskId, turnId: turn.id }
}

test('a saved draft alone never settles a request to change a live workspace file', async (t) => {
  const a = await propose(t)
  assert.equal(a.item().task.status, 'partial')
  assert.equal(a.turn.outcome?.state, 'partial')
  assert.match(a.turn.outcome!.remaining[0]!.detail, /巡场\.md.*待应用/)
  assert.equal(readFileSync(a.file, 'utf8'), original)
  await a.restart()
  assert.equal(a.item().task.status, 'partial')
})

test('inspect, apply and undo keep unrelated human edits, BOM and CRLF in a non-Git folder', async (t) => {
  const a = await propose(t)
  const id = a.turn.originals![0]!.source!.id
  const prepare = () => a.work.previewOriginal(a.taskId, a.turnId, id)
  const publisherApi = publisher(a.work)
  t.after(() => publisherApi.close())
  const commit = async (preview: ReturnType<typeof prepare>) => {
    const { publicationId } = a.send({
      kind: 'original.commit',
      taskId: a.taskId,
      turnId: a.turnId,
      sourceId: id,
      preview: preview.token,
    })
    await publisherApi.settle(publicationId!)
    await publisherApi.settle(publicationId!)
  }
  const notify = taskNotifications()
  const watch = () => notify({ cursor: a.db.cursor, tasks: [a.item().task] })
  watch()
  const stale = prepare()
  assert.match(stale.patch, /\+巡场 16:10/)
  const human = original.replace('163', '189')
  writeFileSync(a.file, human)
  await assert.rejects(commit(stale), /重新预览/)
  assert.equal(readFileSync(a.file, 'utf8'), human)
  const revised = prepare()
  assert.equal(revised.merged, true)
  assert.equal(revised.operation, 'apply')
  assert.doesNotMatch(revised.patch, /^-应急电话/m)
  await commit(revised)
  assert.equal(readFileSync(a.file, 'utf8'), human.replace('16:05', '16:10'))
  assert.equal(a.item().task.outcome?.state, 'delivered')
  assert.equal(a.item().turns[0]?.originals?.[0]?.stage, 'applied')
  writeFileSync(a.file, readFileSync(a.file, 'utf8') + '晚班已读\r\n')
  assert.equal(a.item().task.outcome?.originals?.[0]?.stage, 'applied')
  assert.match(outcomeNotice(a.item().turns[0]!), /原件已应用/)
  assert.match(watch()[0]!.title, /原件已应用/)
  assert.deepEqual(watch(), [])
  const revert = prepare()
  assert.equal(revert.operation, 'undo')
  await commit(revert)
  assert.equal(readFileSync(a.file, 'utf8'), human + '晚班已读\r\n')
  assert.equal(a.item().turns[0]?.originals?.[0]?.stage, 'undone')
  assert.match(watch()[0]!.title, /已撤销/)
  assert.equal(a.item().task.status, 'partial')
})

test('an instruction to leave other files alone does not cancel an explicit write-back', async (t) => {
  const a = await propose(t, '将值守/巡场.md 的巡场时间写回原件，不要改其他文件，也不要交副本。')
  assert.equal(a.item().task.status, 'partial')
  const b = await propose(t, '不要修改原件，只交付副本。')
  assert.equal(b.item().task.status, 'done')
  assert.equal(b.turn.originals, undefined)
  assert.equal(b.item().task.outcome?.originals?.[0]?.stage, 'copy')
  assert.match(outcomeNotice(b.turn), /副本已备好，原件未修改/)
  const c = await propose(t, '把时间写回值守/巡场.md，如果做不到也可以给一份独立改稿。')
  assert.equal(c.item().task.status, 'done')
  assert.equal(c.turn.originals?.[0]?.stage, 'draft')
  assert.equal(c.item().task.outcome?.originals?.[0]?.stage, 'copy')
})
test('conflicting live edits cannot be silently replaced, a copy needs its own decision', async (t) => {
  const a = await propose(t)
  const sourceId = a.turn.originals![0]!.source!.id
  const human = original.replace('16:05', '16:08')
  writeFileSync(a.file, human)
  assert.throws(() => a.work.previewOriginal(a.taskId, a.turnId, sourceId), /同一位置/)
  const accepted = {
    kind: 'original.accept',
    taskId: a.taskId,
    turnId: a.turnId,
    sourceId,
    version: 1,
  } as const
  assert.throws(() => a.send({ ...accepted, version: 0 }), /最新改稿/)
  a.send(accepted)
  assert.equal(a.item().task.status, 'done')
  assert.equal(a.item().turns[0]?.originals?.[0]?.stage, 'accepted')
  assert.equal(readFileSync(a.file, 'utf8'), human)
})

test('requested application does not leak an unaccepted draft to a file-enabled channel', async (t) => {
  const { materialize } = await import('../src/host/channels.ts')
  const a = await propose(t)
  const watch = { id: a.turnId, routeId: 'local-only', epoch: 1, taskId: a.taskId, files: true }
  materialize(a.db, watch)
  materialize(a.db, watch)
  const sent = a.db.list('outgoing')
  assert.deepEqual(
    sent.map((msg) => msg.kind),
    ['answer'],
  )
  assert.match(sent[0]!.text!, /原件待应用/)
})

test('an interrupted installation is not replayed and a stale preview cannot cross an edit', async (t) => {
  const a = await propose(t)
  const sourceId = a.turn.originals![0]!.source!.id
  const preview = () => a.work.previewOriginal(a.taskId, a.turnId, sourceId)
  const command = {
    kind: 'original.commit',
    taskId: a.taskId,
    turnId: a.turnId,
    sourceId,
    preview: preview().token,
  } as const
  const first = a.send(command)
  const api = publisher(a.work)
  t.after(() => api.close())
  await api.settle(first.publicationId!)
  assert.equal(a.item().turns[0]!.originals?.[0]?.publication?.state, 'unknown')
  assert.equal(readFileSync(a.file, 'utf8'), original)
  assert.throws(() => a.send(command), /重新预览/)
  const second = a.send({ ...command, preview: preview().token })
  const late = original.replace('16:05', '16:08')
  writeFileSync(a.file, late)
  await api.settle(second.publicationId!)
  assert.equal(readFileSync(a.file, 'utf8'), late)
  assert.equal(a.item().task.status, 'partial')
  assert.equal(a.item().turns[0]!.originals?.[0]?.publication?.state, 'failed')
})

test('an application request is handled by the diff, not a second conversational permission', async (t) => {
  const a = await agent(t, (_, i) => {
    if (!i) return { tool: 'read_material', args: { source: name } }
    if (i === 1) return { tool: 'write_document', args: { name, body: proposed } }
    if (i === 2) return { tool: 'ask_user', args: { question: '请确认是否应用到原件？' } }
    return { text: '请在原件改动处查看。' }
  })
  const root = temp(t)
  writeFileSync(join(root, name), original)
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '按要求把巡场.md 时间改后写回原件。',
    roots: [connectRoot(a.db, root).id],
  }).taskId!
  const { until } = await import('./helpers.ts')
  await until(() => a.work.item(taskId).task.status !== 'running')
  assert.equal(a.work.item(taskId).task.status, 'partial')
  assert.equal(a.work.item(taskId).turns[0]?.requests.length, 0)
})

test('a pending write-back remains visible after a side question, a branch cannot take it over, accepting a copy clears the original task', async (t) => {
  const a = await propose(t)
  const sourceId = a.turn.originals![0]!.source!.id
  a.send({ kind: 'task.send', taskId: a.taskId, text: '顺便问一下，巡场负责人是谁？' })
  await a.result(a.taskId)
  assert.equal(a.item().task.status, 'partial')
  assert.equal(a.item().task.outcome?.remaining[0]?.reference, sourceId)
  const fork = a.send({ kind: 'task.branch', taskId: a.taskId, mode: 'fork' }).taskId!
  assert.equal(a.work.item(fork).turns[0]?.originals, undefined)
  assert.equal(a.work.item(fork).turns[0]?.outcome?.originals, undefined)
  assert.equal(a.item().task.outcome?.originals?.[0]?.turnId, a.turnId)
  assert.equal(
    a.work.item(fork).turns[0]?.outcome?.remaining.some((r) => r.kind === 'edit'),
    false,
  )
  a.send({ kind: 'original.accept', taskId: a.taskId, turnId: a.turnId, sourceId, version: 1 })
  assert.equal(a.item().task.status, 'done')
  assert.deepEqual(a.item().task.outcome?.remaining, [])
  assert.equal(a.item().task.outcome?.originals?.[0]?.stage, 'accepted')
})
test('a human made the same edit before approval, so no undo can remove the human edit', async (t) => {
  const a = await propose(t)
  const sourceId = a.turn.originals![0]!.source!.id
  writeFileSync(a.file, original.replace('16:05', '16:10'))
  const plan = a.work.previewOriginal(a.taskId, a.turnId, sourceId)
  assert.equal(plan.before, plan.after)
  const pub = publisher(a.work)
  t.after(() => pub.close())
  const action = a.send({
    kind: 'original.commit',
    taskId: a.taskId,
    turnId: a.turnId,
    sourceId,
    preview: plan.token,
  })
  await pub.settle(action.publicationId!)
  assert.equal(a.item().task.status, 'done')
  assert.equal(a.item().turns[0]?.originals?.[0]?.stage, 'matched')
  assert.throws(() => a.work.previewOriginal(a.taskId, a.turnId, sourceId), /处理|一致/)
  assert.equal(readFileSync(a.file, 'utf8'), original.replace('16:05', '16:10'))
})

test('power loss after the atomic move reconciles by reading, never by replacing the path again', async (t) => {
  const a = await propose(t)
  const { installOriginal } = await import('../src/host/files/original.ts')
  const { statSync } = await import('node:fs')
  const sourceId = a.turn.originals![0]!.source!.id
  const preview = a.work.previewOriginal(a.taskId, a.turnId, sourceId)
  const id = a.send({
    kind: 'original.commit',
    taskId: a.taskId,
    turnId: a.turnId,
    sourceId,
    preview: preview.token,
  }).publicationId!
  const row = a.db.require('publications', id)
  assert.equal(installOriginal(a.db, row), 'saved')
  const written = statSync(a.file)
  assert.equal(a.db.require('publications', id).state, 'writing')
  const restarted = publisher(a.work)
  t.after(() => restarted.close())
  assert.equal(a.item().task.status, 'done')
  assert.equal(a.item().turns[0]?.originals?.[0]?.stage, 'applied')
  assert.equal(a.work.previewOriginal(a.taskId, a.turnId, sourceId).operation, 'undo')
  assert.equal(statSync(a.file).mtimeMs, written.mtimeMs)
  assert.equal(statSync(a.file).ino, written.ino)
})

test('an uploaded file alone cannot be treated as a live workspace path', async (t) => {
  const a = await agent(t, (_, i) =>
    i === 0 ? { tool: 'write_document', args: { name, body: proposed } } : { text: '改稿已备好。' },
  )
  const file = a.db.write(() => a.db.put('resources', stash(a.db, name, Buffer.from(original))))
  const taskId = a.send({
    kind: 'task.start',
    text: '把时间调整后直接写回原件，不接受副本。',
    agentId: 'default',
    files: [file.id],
  }).taskId!
  const turn = await a.result(taskId)
  assert.equal(a.work.item(taskId).task.status, 'partial')
  assert.equal(turn.outcome?.originals?.[0]?.stage, 'missing')
  assert.match(turn.outcome!.remaining[0]!.detail, /工作目录/)
  const { materialize } = await import('../src/host/channels.ts')
  materialize(a.db, { id: turn.id, routeId: 'upload-only', epoch: 1, taskId, files: true })
  assert.deepEqual(
    a.db.list('outgoing').map((msg) => msg.kind),
    ['answer'],
  )
})

test('only the latest proposal for one path can be approved, even after accepting its copy', async (t) => {
  let artifactId: string | undefined
  const a = await agent(t, (_, i) =>
    i % 3 === 0
      ? { tool: 'read_material', args: { source: artifactId ?? name } }
      : i % 3 === 1
        ? {
            tool: 'write_document',
            args: {
              name,
              body: proposed.replace('16:10', i > 2 ? '16:12' : '16:11'),
              ...(artifactId ? { artifactId, version: 1 } : {}),
            },
          }
        : { text: '请核对。' },
  )
  const dir = temp(t)
  writeFileSync(join(dir, name), original)
  const id = a.send({
    kind: 'task.start',
    text: '写回原件 巡场.md',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
  }).taskId!
  const first = await a.result(id)
  const old = () => a.work.previewOriginal(id, first.id, first.originals![0]!.source!.id)
  old()
  artifactId = first.originals![0]!.artifactId
  const originalId = first.originals![0]!.source!.id
  a.send({
    kind: 'task.send',
    taskId: id,
    text: '重新调整并写回原件 巡场.md',
    files: [originalId],
    originalId,
  })
  const next = await a.result(id)
  assert.equal(next.originals?.[0]?.stage, 'draft', JSON.stringify(next.steps))
  assert.throws(old, /更新的改稿/)
  const sourceId = next.originals![0]!.source!.id
  const version = a.db.require('artifacts', next.originals![0]!.artifactId!).version
  a.send({ kind: 'original.accept', taskId: id, turnId: next.id, sourceId, version })
  assert.equal(a.work.item(id).task.status, 'done')
  assert.throws(old, /更新的改稿/)
})

test('accepting one of two explicitly requested edits cannot settle the other file', async (t) => {
  const { capture } = await import('../src/host/files/resources.ts')
  const a = await agent(t, (_, i) =>
    !i ? { tool: 'write_document', args: { name, body: proposed } } : { text: '巡场.md 已改。' },
  )
  const root = temp(t)
  const second = '闭馆.txt'
  writeFileSync(join(root, name), original)
  writeFileSync(join(root, second), '保留巡场记录。')
  const dir = connectRoot(a.db, root)
  const files = [name, second].map((path) => capture(a.db, dir.id, path).id)
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '分别修改巡场.md 和闭馆.txt，两份都直接写回原件。',
    files,
  }).taskId!
  const turn = await a.result(id)
  assert.deepEqual(
    turn.originals?.map((o) => o.stage),
    ['draft', 'missing'],
  )
  assert.equal(turn.originals![1]!.source?.id, files[1])
  a.send({ kind: 'original.accept', taskId: id, turnId: turn.id, sourceId: files[0]!, version: 1 })
  const task = a.work.item(id).task
  assert.equal(task.status, 'partial')
  assert.equal(task.outcome?.remaining.length, 1)
  assert.match(task.outcome!.remaining[0]!.detail, /闭馆.txt/)
  assert.deepEqual(
    task.outcome?.originals?.map((f) => f.stage),
    ['accepted', 'missing'],
  )
})

test('writing an incidental same-name draft cannot satisfy a different original named in the request', async (t) => {
  const { capture } = await import('../src/host/files/resources.ts')
  const a = await agent(t, (_, i) =>
    !i ? { tool: 'write_document', args: { name, body: proposed } } : { text: '请核对。' },
  )
  const root = temp(t)
  writeFileSync(join(root, name), original)
  const target = '闭馆时间.txt'
  writeFileSync(join(root, target), '闭馆 22 点。')
  const dir = connectRoot(a.db, root)
  const files = [name, target].map((path) => capture(a.db, dir.id, path).id)
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '直接写回闭馆时间.txt 原件，另外的附件仅参考。',
    files,
  }).taskId!
  const turn = await a.result(id)
  assert.equal(turn.originals?.[0]?.source?.id, files[1])
  assert.equal(turn.originals?.[0]?.stage, 'missing')
  assert.equal(turn.originals?.length, 1)
})

test('a detached directory prevents writes but its verified draft can still be accepted', async (t) => {
  const a = await propose(t)
  const sourceId = a.turn.originals![0]!.source!.id
  a.send({ kind: 'task.roots', taskId: a.taskId, revision: 0, roots: [] })
  assert.throws(() => a.work.previewOriginal(a.taskId, a.turnId, sourceId), /工作目录/)
  a.send({ kind: 'original.accept', taskId: a.taskId, turnId: a.turnId, sourceId, version: 1 })
  assert.equal(a.item().task.status, 'done')
  assert.equal(a.item().task.outcome?.originals?.[0]?.stage, 'accepted')
  assert.equal(readFileSync(a.file, 'utf8'), original)
})
