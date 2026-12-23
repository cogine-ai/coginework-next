import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileReferences } from '../src/host/files/mentions.ts'
import { publisher } from '../src/host/files/publications.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { agent } from './fixtures/agent.ts'
import { temp, until } from './helpers.ts'

const read = (source: string) => ({ tool: 'read_material', args: { source } })
const write = (name: string, body: string, target?: string) => ({
  tool: 'write_document',
  args: { name, body, target },
})
const paths = ['packaging/wave.md', 'cutting/wave.md']
const message = '分别修改 packaging/wave.md 和 cutting/wave.md，班组改成 K8，写回原件。'

async function workshop(
  t: TestContext,
  sequence: ReturnType<typeof read | typeof write>[],
  text = message,
) {
  const a = await agent(t, (_, i) => sequence[i] ?? { text: '安排好了' })
  const dir = temp(t)
  for (const path of paths) {
    mkdirSync(join(dir, path.split('/')[0]!))
    writeFileSync(join(dir, path), '任务 扫尾\r\n班组 K2\r\n')
  }
  const root = connectRoot(a.db, dir)
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    text,
  }) as { taskId: string; turnId: string }
  const turn = await a.result(taskId)
  const p = publisher(a.work)
  t.after(() => p.close())
  const preview = (sourceId: string) => a.work.previewOriginal(taskId, turnId, sourceId)
  async function apply(sourceId: string) {
    const token = preview(sourceId).token
    const receipt = a.send({ kind: 'original.commit', taskId, turnId, sourceId, preview: token })
    await p.settle(receipt.publicationId!)
  }
  return { ...a, turn, taskId, turnId, dir, root, preview, apply, item: () => a.work.item(taskId) }
}

test('conjunctions, actual folder names, quoted spaces and sentence punctuation stay distinct', async (t) => {
  const dir = temp(t)
  for (const folder of ['舞台', '放映', '和平', '平']) {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, '交接.md'), '等待\n')
  }
  const a = await agent(t, () => ({ text: '待补充' }))
  const root = connectRoot(a.db, dir)
  const files = async (text: string) => {
    const id = a.send({ kind: 'task.start', agentId: 'default', roots: [root.id], text }).taskId!
    return (await a.result(id)).originals?.map((o) => o.path)
  }
  for (const joint of [' 和', '和', ' 与', ' 以及', ' 和 ']) {
    assert.deepEqual(
      await files(
        '请按转场.tsv 的最新安排，分别更新舞台/交接.md' + joint + '放映/交接.md 的频道，写回两份原件。',
      ),
      ['舞台/交接.md', '放映/交接.md'],
    )
  }
  assert.deepEqual(await files('分别更新舞台/交接.md 和平/交接.md，写回两份原件。'), [
    '舞台/交接.md',
    '和平/交接.md',
  ])
  assert.deepEqual(await files('写回 舞台/交接.md，别动 放映/交接.md。'), ['舞台/交接.md'])
  assert.deepEqual(await files('修改 舞台/交接.md 和 放映/交接.md，不要写回原件。'), undefined)
  for (const request of [
    '把 放映/交接.md 原样保存，不作修改，再修改 舞台/交接.md。',
    '不需要修改 放映/交接.md，请修改 舞台/交接.md。',
    '把 舞台/交接.md 的时间改为八点，其他部分不做任何修改。',
    '更新 舞台/交接.md，放映/交接.md 不要修改。',
  ])
    assert.deepEqual(await files(request), ['舞台/交接.md'], request)
  for (const request of [
    '把 舞台/交接.md 原样保存，不做任何修改。',
    '把 舞台/交接.md 的标题不要修改，保留原样。',
    '把 舞台/交接.md 原样保存，不修改原件。',
    '修改 舞台/交接.md 后另存，不要对原件作任何修改。',
  ])
    assert.deepEqual(await files(request), undefined, request)
  assert.deepEqual(
    fileReferences('Read "first day.md", then create final.json.').map((x) => [x.path, x.role]),
    [
      ['first day.md', 'input'],
      ['final.json', 'output'],
    ],
  )
})

test('same bytes in distinct folders retain separate paths, proposals, receipts and undo', async (t) => {
  const body = '任务 扫尾\n班组 K8'
  const a = await workshop(t, [
    ...paths.map(read),
    write('wave.md', body, paths[1]),
    write(paths[0]!, body),
  ])
  assert.deepEqual(
    a.turn.originals?.map((o) => o.stage),
    ['draft', 'draft'],
    JSON.stringify(a.turn.steps),
  )
  const files = a.turn.originals!.map((t) => t.source!.id)
  assert.equal(new Set(files).size, 2)
  assert.equal(new Set(a.turn.originals!.map((o) => o.artifactId)).size, 2)
  for (const [i, id] of files.entries()) assert.equal(a.preview(id).path, paths[i])
  await a.apply(files[1]!)
  assert.equal(a.item().task.status, 'partial')
  await a.apply(files[0]!)
  assert.equal(a.item().task.outcome?.state, 'delivered')
  for (const file of paths)
    assert.equal(readFileSync(join(a.dir, file), 'utf8'), '任务 扫尾\r\n班组 K8\r\n')
  await a.apply(files[0]!)
  assert.match(readFileSync(join(a.dir, paths[0]!), 'utf8'), /K2/)
  assert.match(readFileSync(join(a.dir, paths[1]!), 'utf8'), /K8/)
  await a.apply(files[1]!)
  assert.match(readFileSync(join(a.dir, paths[1]!), 'utf8'), /K2/)
})

test('a named but unread sibling stays open after restart and a side question, until explicitly dismissed', async (t) => {
  const a = await workshop(t, [read(paths[0]!), write('wave.md', '班组 K8', paths[0])])
  const [first, second] = a.turn.originals!
  assert.equal(second?.unread, true)
  assert.match(JSON.stringify(a.calls.at(-1)), /cutting\/wave/)
  await a.apply(first!.source!.id)
  await a.restart()
  a.send({ kind: 'task.send', taskId: a.taskId, text: '对了，帮我想个英文代号' })
  const last = await a.result(a.taskId)
  assert.equal(last.outcome?.state, 'partial')
  assert.equal(last.outcome?.remaining[0]?.turnId, a.turnId)
  assert.match(last.outcome!.remaining[0]!.detail, /cutting\/wave.*尚未读取/)
  const dismiss = {
    kind: 'target.dismiss' as const,
    taskId: a.taskId,
    turnId: a.turnId,
    reference: second!.source!.id,
  }
  a.send(dismiss)
  assert.equal(a.item().task.outcome?.remaining.length, 0)
  assert.throws(() => a.send(dismiss), /待办|刷新/)
  assert.match(readFileSync(join(a.dir, paths[1]!), 'utf8'), /K2/)
})

test('a bare name cannot choose between an opened and an unopened original', async (t) => {
  const a = await workshop(t, [read(paths[1]!), write('wave.md', '新内容')])
  assert.equal(a.turn.steps.at(-1)?.status, 'error')
  assert.match(a.turn.steps.at(-1)!.summary, /同名/)
  assert.equal(a.turn.outcome?.remaining.length, 2)
  assert.equal(a.item().artifacts.length, 0)
})

test('an agent can fix a malformed named file, and only the real bytes receive a delivery receipt', async (t) => {
  const a = await workshop(
    t,
    [write('count.json', '参考总数 4'), write('count.json', '{"count":4}')],
    '生成 count.json，包含 count 字段。',
  )
  assert.equal(a.turn.steps[0]?.status, 'error')
  assert.match(a.turn.steps[0]?.summary ?? '', /JSON/)
  assert.equal(a.turn.verified?.name, 'count.json')
  assert.equal(a.turn.verified?.version, 1)
  const content = readResource(a.db, a.db.require('resources', a.turn.verified!.resourceId))
  assert.equal(content.toString(), '{"count":4}')
})

test('named outputs cannot be replaced by an explanation, even without a format picker', async (t) => {
  const a = await agent(t, (_, i) => (i ? { text: '都完成了。' } : write('notes.md', '运行遇到问题')))
  const { taskId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '生成 manifest.json 和 digest.csv。',
  })
  const turn = await a.result(taskId!)
  assert.equal(turn.outcome?.state, 'partial')
  assert.deepEqual(
    turn.expected?.map((f) => f.name),
    ['manifest.json', 'digest.csv'],
  )
  assert.equal(turn.verified, undefined)
  assert.equal(a.calls.length, 3)
  assert.match(JSON.stringify(a.calls.at(-1)?.messages.at(-1)), /digest.csv/)
})

for (const repaired of [true, false])
  test('live correction checks every committed edition, repair=' + repaired, async (t) => {
    const hold = Promise.withResolvers<void>()
    const a = await agent(t, (_, i) => {
      if (i === 0) return write('labels.md', '旧楼')
      if (i === 1) return write('post.txt', '旧楼')
      if (i === 2) return { text: '已生成', beforeHeaders: hold.promise }
      if (i === 3) return read('labels.md')
      if (i === 4)
        return {
          tool: 'write_document',
          args: { name: 'labels.md', body: '新楼', artifactId: file('labels.md'), version: 1 },
        }
      if (i === 5) return write('extra.md', '新楼')
      if (repaired && i === 7) return read('post.txt')
      if (repaired && i === 8)
        return {
          tool: 'write_document',
          args: { name: 'post.txt', body: '新楼', artifactId: file('post.txt'), version: 1 },
        }
      return { text: '已更正。' }
    })
    function file(name: string): string {
      return a.db.list('artifacts').find((f) => f.name === name)!.id
    }
    const { taskId, turnId } = a.send({
      kind: 'task.start',
      agentId: 'default',
      text: '做两份不同的报到须知，集合地点旧楼',
      required: 'document',
    })
    await until(() => a.calls.length === 3)
    a.send({ kind: 'run.revise', turnId: turnId!, taskId: taskId!, text: '都改成新楼', revision: 0 })
    hold.resolve()
    const turn = await a.result(taskId!)
    assert.equal(turn.correction?.state, 'applied')
    assert.equal(turn.outcome?.state, repaired ? 'delivered' : 'partial', JSON.stringify(turn))
    assert.equal(turn.expected?.length, 2)
    assert.equal(
      turn.expected?.find((f) => f.name === 'post.txt')?.state,
      repaired ? 'verified' : 'pending',
    )
    assert.ok(!JSON.stringify(turn.verified).includes('extra.md'))
    assert.equal(turn.verified?.additional?.length ?? 0, repaired ? 1 : 0)
  })

test('an absent second path stays actionable through reconnect, side question and continuation without redoing the first', async (t) => {
  const a = await agent(t, (_req, i) => sequence[i] ?? { text: '我会保留没完成的部分' })
  const sequence = [
    read('要求.md'),
    read('和平/交付与验收.md'),
    write('交付与验收.md', '已分派', '和平/交付与验收.md'),
  ]
  const dir = temp(t),
    folder = connectRoot(a.db, dir)
  mkdirSync(join(dir, '和平'))
  writeFileSync(join(dir, '要求.md'), '改成已分派\n')
  writeFileSync(join(dir, '和平/交付与验收.md'), '准备\n')
  const p = publisher(a.work)
  t.after(() => p.close())
  const { taskId: id, turnId: firstId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [folder.id],
    text: '参考要求.md，分别更新和平/交付与验收.md和西路/交付与验收.md，写回原件。',
  })
  const taskId = id!
  const first = await a.result(taskId)
  assert.deepEqual(
    first.originals?.map((o) => o.path),
    ['和平/交付与验收.md', '西路/交付与验收.md'],
  )
  const [one, two] = first.originals!
  assert.equal(one?.stage, 'draft')
  assert.ok(two?.pendingId && two.unread && !two.source)
  const sourceId = one!.source!.id,
    preview = a.work.previewOriginal(taskId, firstId!, sourceId)
  await p.settle(
    a.send({ kind: 'original.commit', taskId, turnId: firstId!, sourceId, preview: preview.token })
      .publicationId!,
  )
  await a.restart()
  a.send({ kind: 'task.send', taskId, text: '顺便解释一下这次改动' })
  const unrelated = await a.result(taskId)
  assert.equal(unrelated.outcome?.remaining[0]?.reference, two.pendingId)
  assert.equal(unrelated.outcome?.remaining[0]?.turnId, firstId)
  mkdirSync(join(dir, '西路'))
  writeFileSync(join(dir, '西路/交付与验收.md'), '待分派\n')
  sequence[a.calls.length] = read('西路/交付与验收.md')
  sequence[a.calls.length + 1] = write('交付与验收.md', '已分派', '西路/交付与验收.md')
  const now = a.send({ kind: 'task.send', taskId, text: '继续，只补没做完的那份' })
  const second = await a.result(taskId)
  assert.deepEqual(
    second.originals?.map((o) => [o.path, o.stage]),
    [['西路/交付与验收.md', 'draft']],
  )
  assert.equal(second.outcome?.remaining.length, 1)
  assert.throws(
    () => a.send({ kind: 'target.dismiss', taskId, turnId: firstId!, reference: two.pendingId! }),
    /刷新|已有新进展/,
  )
  const ticket = second.originals![0]!.source!.id,
    next = a.work.previewOriginal(taskId, now.turnId!, ticket)
  await p.settle(
    a.send({
      kind: 'original.commit',
      taskId,
      turnId: now.turnId!,
      sourceId: ticket,
      preview: next.token,
    }).publicationId!,
  )
  assert.equal(a.work.item(taskId).task.outcome?.state, 'delivered')
  for (const path of ['和平', '西路'])
    assert.equal(readFileSync(join(dir, path, '交付与验收.md'), 'utf8'), '已分派\n')
  assert.equal(readFileSync(join(dir, '要求.md'), 'utf8'), '改成已分派\n')
})

test('a live change to two namesake originals requires a new proposal for each, even after both were drafted', async (t) => {
  const hold = Promise.withResolvers<void>()
  const actions = [
    ...paths.map(read),
    ...paths.map((f) => write('wave.md', '初定', f)),
    { text: '待核对', beforeHeaders: hold.promise },
    write('wave.md', '确定', paths[1]),
  ]
  const a = await agent(t, (_req, i) => actions[i] ?? { text: '更新完成' })
  const dir = temp(t),
    root = connectRoot(a.db, dir)
  for (const p of paths) {
    mkdirSync(join(dir, p.split('/')[0]!))
    writeFileSync(join(dir, p), '筹备\n')
  }
  const { taskId: id, turnId: turn } = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    text: '把 packaging/wave.md 和 cutting/wave.md 改成初定，写回原件',
  })
  await until(() => a.calls.length === 5)
  a.send({ kind: 'run.revise', taskId: id!, turnId: turn!, revision: 0, text: '两份都改成确定' })
  hold.resolve()
  const changed = await a.result(id!)
  assert.equal(changed.correction?.state, 'applied')
  assert.deepEqual(
    changed.originals?.map((t) => t.stage),
    ['missing', 'draft'],
  )
  assert.equal(changed.outcome?.state, 'partial')
  assert.equal(changed.outcome?.remaining.length, 2)
  const [open, draft] = changed.originals!
  assert.throws(() => a.work.previewOriginal(id!, turn!, open!.source!.id), /关联原件|改稿/)
  const preview = a.work.previewOriginal(id!, turn!, draft!.source!.id)
  assert.match(preview.patch, /确定/)
  assert.doesNotMatch(preview.patch, /初定/)
})

test('a provider failure leaves the requested originals pending, never promotes the unverified draft, and a later turn can resume them', async (t) => {
  const a = await agent(
    t,
    (_req, i) =>
      [
        read(paths[0]!),
        write('wave.md', '未复核', paths[0]),
        { status: 400, error: '无法完成推理' },
        { text: '这是补问的答案。' },
      ][i] ?? { text: '暂缺资料。' },
  )
  const dir = temp(t),
    folder = connectRoot(a.db, dir)
  for (const p of paths) {
    mkdirSync(join(dir, p.split('/')[0]!))
    writeFileSync(join(dir, p), '原稿\n')
  }
  const { taskId: id, turnId: origin } = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [folder.id],
    text: message,
  })
  const taskId = id!
  const failed = await a.result(taskId)
  assert.equal(failed.status, 'failed')
  assert.equal(a.work.item(taskId).task.status, 'failed')
  assert.equal(failed.outcome?.remaining.length, 2)
  assert.equal(failed.originals?.[0]?.stage, 'missing')
  assert.throws(() => a.work.previewOriginal(taskId, origin!, failed.originals![0]!.source!.id))
  assert.equal(readFileSync(join(dir, paths[0]!), 'utf8'), '原稿\n')
  await a.restart()
  a.send({ kind: 'task.send', taskId, text: '补充问下，这个词怎么读？' })
  const side = await a.result(taskId)
  assert.equal(side.outcome?.state, 'partial')
  assert.equal(side.outcome?.remaining.filter((x) => x.turnId === origin).length, 2)
  a.send({
    kind: 'target.dismiss',
    taskId,
    turnId: origin!,
    reference: failed.originals![1]!.source!.id,
  })
  a.send({ kind: 'task.send', taskId, text: '继续还欠的那一份' })
  const next = await a.result(taskId)
  assert.deepEqual(
    next.originals?.map((o) => o.path),
    [paths[0]],
  )
})

test('clearing a failed delivery target does not turn a failed request into a success', async (t) => {
  const a = await agent(t, () => ({ status: 400, error: 'missing provider input' }))
  const { taskId, turnId } = a.send({ kind: 'task.start', agentId: 'default', text: '生成 校对.md。' })
  const failed = await a.result(taskId!)
  assert.equal(failed.status, 'failed')
  a.send({
    kind: 'target.dismiss',
    taskId: taskId!,
    turnId: turnId!,
    reference: failed.expected![0]!.id!,
  })
  assert.equal(a.work.item(taskId!).task.status, 'failed')
  assert.equal(a.work.item(taskId!).task.outcome?.remaining.length ?? 0, 0)
})

for (const extra of [false, true])
  test(
    'input, in-place proposal and explicit new file keep separate obligations · receipt=' + extra,
    async (t) => {
      const a = await agent(t, (_req, i) => {
        const calls = [read('顺序.md'), read('分组.md'), write('分组.md', 'A-7', '分组.md')]
        if (extra) calls.push(write('概要.txt', '按新顺序编入 A-7'))
        return calls[i] ?? { text: '已安排。' }
      })
      const dir = temp(t)
      const root = connectRoot(a.db, dir)
      writeFileSync(join(dir, '顺序.md'), '新分组 A-7\n')
      writeFileSync(join(dir, '分组.md'), '未定\n')
      const p = publisher(a.work)
      t.after(() => p.close())
      const { taskId, turnId } = a.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [root.id],
        text: '参考顺序.md，更新分组.md并写回原件，同时新建概要.txt。',
      })
      const r = await a.result(taskId!)
      assert.deepEqual(
        r.originals?.map((f) => [f.path, f.stage]),
        [['分组.md', 'draft']],
      )
      assert.deepEqual(
        r.expected?.map((f) => [f.name, f.state]),
        [['概要.txt', extra ? 'verified' : 'pending']],
      )
      assert.equal(r.verified?.name, extra ? '概要.txt' : undefined)
      const id = r.originals![0]!.source!.id
      const preview = a.work.previewOriginal(taskId!, turnId!, id)
      await p.settle(
        a.send({
          kind: 'original.commit',
          taskId: taskId!,
          turnId: turnId!,
          sourceId: id,
          preview: preview.token,
        }).publicationId!,
      )
      assert.equal(readFileSync(join(dir, '顺序.md'), 'utf8'), '新分组 A-7\n')
      assert.equal(readFileSync(join(dir, '分组.md'), 'utf8'), 'A-7\n')
      assert.equal(a.work.item(taskId!).task.outcome?.state, extra ? 'delivered' : 'partial')
      if (!extra)
        assert.match(a.work.item(taskId!).task.outcome?.remaining[0]?.detail ?? '', /概要.txt/)
    },
  )

test('the agent can propose an edit to a named source without a write-back keyword, never install it or bypass copy-only instructions', async (t) => {
  const path = paths[0]!
  const script = [read(path), write('wave.md', '班次 K7', path)]
  const a = await workshop(t, script, '请把 packaging/wave.md 里的班次写得更简洁。')
  const target = a.turn.originals?.[0]
  assert.ok(target?.source)
  assert.equal(target.allowCopy, true)
  assert.equal(a.turn.outcome?.remaining.length, 0)
  assert.equal(a.preview(target.source.id).path, path)
  assert.match(readFileSync(join(a.dir, path), 'utf8'), /班组 K2/)
  for (const text of ['帮我解释一下班次', '阅读 packaging/wave.md，只交付副本，不要修改原件。']) {
    const b = await workshop(t, script, text)
    assert.equal(b.turn.steps.at(-1)?.status, 'error')
    assert.equal(b.turn.originals, undefined)
    assert.match(readFileSync(join(b.dir, path), 'utf8'), /班组 K2/)
  }
})

test('keeping a page unchanged delivers it without requesting a writable original', async (t) => {
  const a = await agent(t, (_, i) =>
    i === 0 ? write('gallery.html', '<h1>撤展</h1>') : { text: '已按原样保存。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '先把上次的gallery.html原样保存，不作修改。',
  }).taskId!
  const turn = await a.result(taskId)
  assert.equal(turn.originals?.length ?? 0, 0)
  assert.equal(turn.outcome?.state, 'delivered', JSON.stringify(turn.outcome))
  assert.equal(a.work.item(taskId).artifacts.length, 1)
})
