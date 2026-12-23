import { execFileSync } from 'node:child_process'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { publisher } from '../src/host/files/publications.ts'
import { installOriginal } from '../src/host/files/original.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'

const names = ['站台.txt', '手册.md']
const original = '开场 13:00\n演示 14:00\n散场 16:00\n'
const draft = original.replace('13:00', '13:30')
const extra = '手写备注 记得回收\n'
async function proposals(t: TestContext) {
  const a = await agent(t, (_, i) => {
    if (i < 4) {
      const name = names[Math.floor(i / 2)]!
      return i % 2
        ? { tool: 'write_document', args: { name, body: draft.trim() } }
        : { tool: 'read_material', args: { source: name } }
    }
    return { text: i === 4 ? '请确认两份改稿。' : '已经替你撤销，开场改成了 22:00。' }
  })
  const path = temp(t)
  const file = (i: number) => join(path, names[i]!)
  const put = (i: number, text: string) => writeFileSync(file(i), text)
  const read = () => names.map((_, i) => readFileSync(file(i), 'utf8'))
  names.forEach((_, i) => put(i, original))
  const root = connectRoot(a.db, path)
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    text: '把站台.txt 和手册.md 两份原件的开场时间都直接改为 13:30，写回原文件。',
  }).taskId!
  const turn = await a.result(taskId)
  const turnId = turn.id
  const item = () => a.work.item(taskId)
  assert.equal(turn.status, 'done', turn.error)
  assert.deepEqual(
    turn.originals?.map((o) => o.stage),
    ['draft', 'draft'],
    JSON.stringify(turn.steps.map((s) => s.summary)),
  )
  const service = publisher(a.work)
  t.after(() => service.close())
  const preview = () => turn.originals!.map((o) => a.work.previewOriginal(taskId, turnId, o.source!.id))
  const action = () => {
    const plans = preview()
    return {
      kind: 'original.commitGroup' as const,
      taskId,
      turnId,
      operation: plans[0]!.operation,
      members: plans.map((p, i) => ({ sourceId: turn.originals![i]!.source!.id, preview: p.token })),
    }
  }
  const save = async () => {
    const r = a.send(action())
    assert.equal(r.publicationIds!.length, 2)
    await service.settle(r.publicationId!)
    await service.settle(r.publicationIds![1]!)
    return r.publicationIds!.map((id) => a.db.require('publications', id))
  }
  async function ask(text = '撤回你刚才对这两份原件的改动，保留别人后来加的字。') {
    a.send({ kind: 'task.send', taskId, text })
    return await a.result(taskId)
  }
  return { ...a, file, put, read, taskId, turnId, item, service, action, preview, save, ask }
}

test('undo the last real write as a group, reconcile both receipts, keep independent edits', async (t) => {
  const a = await proposals(t)
  assert.deepEqual(
    (await a.save()).map((p) => p.state),
    ['saved', 'saved'],
  )
  assert.deepEqual(a.read(), [draft, draft])
  a.put(1, draft + extra)
  await a.restart()
  const undo = await a.ask()
  assert.deepEqual(
    undo.reversal?.members.map((m) => m.path),
    names,
  )
  assert.equal(undo.originals, undefined)
  assert.equal(a.item().task.status, 'partial')
  assert.doesNotMatch(undo.reply, /已经替你|22:00/)
  assert.match(undo.reply, /待确认/)
  assert.deepEqual(a.read(), [draft, draft + extra])
  assert.ok(a.preview().every((p) => p.operation === 'undo' && p.patch.includes('+开场 13:00')))
  assert.deepEqual(
    (await a.save()).map((p) => p.state),
    ['saved', 'saved'],
  )
  assert.deepEqual(a.read(), [original, original + extra])
  assert.equal(a.item().task.status, 'done', JSON.stringify(a.item().task.outcome))
  const last = a.item().turns.at(-1)!
  assert.equal(last.outcome?.state, 'delivered')
  assert.ok(last.reversal?.members.every((m) => m.verified))
  assert.ok(a.item().turns[0]?.originals?.every((o) => o.withdrawnBy === last.id))
  assert.match(last.reply, /13:00/)
  assert.match(last.reply, /已保留其他位置/)
  assert.ok(a.db.list('publications').every((p) => !p.message?.includes('重启')))
  const repeat = await a.ask()
  assert.ok(repeat.reversal?.members.every((m) => m.verified))
  assert.deepEqual(a.read(), [original, original + extra])
  assert.equal(a.db.list('publications').length, 4)
})

test('a stale or duplicate member leaves neither partial intents nor changed originals', async (t) => {
  const a = await proposals(t)
  const group = a.action()
  assert.throws(() => a.send({ ...group, members: [group.members[0]!, group.members[0]!] }), /重新预览/)
  assert.throws(() => a.send({ ...group, operation: 'undo' }), /重新预览/)
  a.put(1, original + extra)
  assert.throws(() => a.send(group), /重新预览/)
  assert.deepEqual(a.db.list('publications'), [])
  assert.deepEqual(a.read(), [original, original + extra])
  const r = a.send(a.action())
  a.put(1, original.replace('13:00', '12:40'))
  await a.service.settle(r.publicationId!)
  assert.deepEqual(a.read(), [original, original.replace('13:00', '12:40')])
  assert.ok(a.db.list('publications').every((p) => p.state === 'failed'))
})

test('interrupted group restores only owned moves, never the other writer’s equal replacement', async (t) => {
  for (const other of [false, true]) {
    const a = await proposals(t)
    const r = a.send(a.action())
    installOriginal(a.db, a.db.require('publications', r.publicationId!))
    assert.deepEqual(a.read(), [draft, original])
    if (other) {
      const tmp = a.file(0) + '.human'
      writeFileSync(tmp, draft)
      renameSync(tmp, a.file(0))
    }
    await publisher(a.work).close()
    assert.deepEqual(a.read(), [other ? draft : original, original])
    assert.equal(a.db.require('publications', r.publicationId!).state, other ? 'unknown' : 'failed')
    assert.equal(a.item().task.status, 'partial')
  }
})

test('a completed interrupted group is recognized without a second write', async (t) => {
  const a = await proposals(t)
  const r = a.send(a.action())
  for (const id of r.publicationIds!) installOriginal(a.db, a.db.require('publications', id))
  await publisher(a.work).close()
  assert.deepEqual(a.read(), [draft, draft])
  assert.equal(a.item().task.status, 'done')
  assert.ok(a.item().turns[0]?.originals?.every((o) => o.stage === 'applied'))
})

test('explicit subset, negation and conflict are scoped to the requested originals', async (t) => {
  const a = await proposals(t)
  await a.save()
  const unrelated = await a.ask('先不要撤销刚才的改动，只解释撤销。')
  assert.equal(unrelated.reversal, undefined)
  const undo = await a.ask('请只撤销刚才对「手册.md」原件的修改。')
  assert.deepEqual(
    undo.reversal?.members.map((x) => x.path),
    [names[1]],
  )
  const sourceId = undo.reversal!.members[0]!.sourceId
  a.put(1, original.replace('13:00', '14:15'))
  assert.throws(() => a.work.previewOriginal(a.taskId, a.turnId, sourceId), /同一位置/)
  assert.deepEqual(a.read(), [draft, original.replace('13:00', '14:15')])
})

test('a new request about an already reversed group checks for later changes instead of claiming another write', async (t) => {
  const a = await proposals(t)
  await a.save()
  await a.ask()
  await a.save()
  a.put(1, original.replace('13:00', '15:40'))
  const fresh = await a.ask()
  assert.match(fresh.reply, /手册\.md.*撤销后原件又有修改/)
  assert.equal(fresh.outcome?.state, 'partial')
  assert.equal(fresh.outcome?.remaining[0]?.kind, 'check')
  assert.equal(a.db.list('publications').length, 4)
  assert.ok(a.read()[1]?.includes('15:40'))
})

test('a conflicting member is named before confirmation, and the others can be resolved one by one', async (t) => {
  const a = await proposals(t)
  await a.save()
  const other = draft.replace('13:30', '09:10')
  a.put(1, other)
  const u = await a.ask()
  assert.match(u.reply, /手册\.md.*同一位置/)
  assert.equal(u.outcome?.remaining.length, 2)
  const first = u.reversal!.members[0]!.sourceId
  const { token } = a.work.previewOriginal(a.taskId, a.turnId, first)
  const receipt = a.send({
    kind: 'original.commit',
    taskId: a.taskId,
    turnId: a.turnId,
    sourceId: first,
    preview: token,
  })
  await a.service.settle(receipt.publicationId!)
  const after = a.item().turns.at(-1)!
  assert.match(after.reply, /站台\.txt.*已恢复.*13:00/)
  assert.match(after.reply, /手册\.md.*同一位置/)
  assert.equal(after.outcome?.remaining.length, 1)
  assert.deepEqual(a.read(), [original, other])
  assert.equal((await a.ask('请撤销一份原件的改动。')).reversal, undefined)
})

test('the last confirmation is narrower than the original proposal when files were committed one by one', async (t) => {
  const a = await proposals(t)
  for (const source of a.action().members) {
    const r = a.send({ kind: 'original.commit', taskId: a.taskId, turnId: a.turnId, ...source })
    await a.service.settle(r.publicationId!)
  }
  assert.deepEqual(a.read(), [draft, draft])
  const latest = await a.ask('请撤回刚才那次写回。')
  assert.deepEqual(
    latest.reversal?.members.map((m) => m.path),
    [names[1]],
  )
  const named = await a.ask('请只撤回刚才对「站台.txt」原件的修改。')
  assert.deepEqual(
    named.reversal?.members.map((m) => m.path),
    [names[0]],
  )
  // Referring to the file set is distinct from the most recent click.
  for (const text of [
    '把你刚改的那组原件恢复到改动前，别影响别人后来添的内容。',
    'Undo the last batch of changes to the originals.',
    '请把刚才那批原文件都改回去。',
  ]) {
    const group = await a.ask(text)
    assert.deepEqual(
      group.reversal?.members.map((m) => m.path),
      names,
      text,
    )
    assert.ok(group.reversal?.members.every((m) => !m.verified))
    assert.equal(group.outcome?.state, 'partial')
  }
  const every = await a.ask('撤回刚才对两份原件的改动。')
  assert.deepEqual(
    every.reversal?.members.map((m) => m.path),
    names,
  )
  assert.deepEqual(a.read(), [draft, draft])
  a.put(0, draft + extra)
  await a.save()
  assert.deepEqual(a.read(), [original + extra, original])
  const repeated = await a.ask('撤销你刚才改的这组原文件。')
  assert.deepEqual(
    repeated.reversal?.members.map((m) => m.path),
    names,
  )
  assert.ok(repeated.reversal?.members.every((m) => m.verified))
  assert.equal(a.db.list('publications').length, 4)
})

test('a question about returning to an older state must not choose an undo', async (t) => {
  const a = await proposals(t)
  await a.save()
  for (const text of [
    '不要恢复到上次写回之前，先列出原件。',
    '怎么退回到上次修改前？',
    'How can I roll back the last changes?',
  ]) {
    const answer = await a.ask(text)
    assert.equal(answer.reversal, undefined, text)
  }
  assert.deepEqual(a.read(), [draft, draft])
})

test('a selective inverse keeps the staged version, unrelated work and a later edit, and rejects an index-only race', async (t) => {
  const a = await proposals(t)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.autocrlf=false',
        ...args,
      ],
      { cwd: join(a.file(0), '..'), encoding: 'utf8' },
    )
  git('init', '-q')
  a.put(0, original.replace('13:00', '12:15'))
  git('add', '--', ...names)
  git('-c', 'user.name=Reader', '-c', 'user.email=reader@example.invalid', 'commit', '-qm', 'before')
  const head = git('rev-parse', 'HEAD')
  a.put(0, original)
  git('add', '--', names[0]!)
  const stage = (i: number) => git('show', ':' + names[i])
  assert.equal(stage(0), original)
  await a.save()
  a.put(0, draft + extra)
  const pick = () => {
    const preview = a.preview()[0]!
    assert.equal(preview.operation, 'undo')
    assert.ok(preview.indexEntry)
    assert.match(preview.patch, /\+开场 13:00/)
    assert.doesNotMatch(preview.patch, /-手写备注/)
    return {
      kind: 'original.commit' as const,
      taskId: a.taskId,
      turnId: a.turnId,
      sourceId: a.action().members[0]!.sourceId,
      preview: preview.token,
    }
  }
  const prior = pick()
  git('add', '--', names[0]!)
  assert.throws(() => a.send(prior), /暂存区/)
  assert.deepEqual(a.read(), [draft + extra, draft])
  const intent = a.send(pick())
  git('reset', '-q', 'HEAD', '--', names[0]!)
  await a.service.settle(intent.publicationId!)
  assert.equal(a.db.require('publications', intent.publicationId!).state, 'failed')
  assert.deepEqual(a.read(), [draft + extra, draft])
  a.put(0, original)
  git('add', '--', names[0]!)
  a.put(0, draft + extra)
  const valid = pick()
  git('add', '--', names[1]!)
  const index = () => readFileSync(join(a.file(0), '..', '.git', 'index'))
  const stamp = index()
  await a.service.settle(a.send(valid).publicationId!)
  await a.restart()
  assert.deepEqual(index(), stamp)
  assert.deepEqual(a.read(), [original + extra, draft])
  assert.equal(stage(0), original)
  assert.equal(stage(1), draft)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(
    a.item().turns[0]!.originals?.map((o) => o.stage),
    ['undone', 'applied'],
  )
})
