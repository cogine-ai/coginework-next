import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { decisionText } from '../src/host/runtime/preparation.ts'
import { temp, until } from './helpers.ts'
import { changesTo } from '../src/host/files/inputs.ts'
import { draftDeclarations } from '../src/host/files/prepared.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import { deliveryCandidates } from '../src/host/files/verify.ts'
import { prematureClaim } from '../src/host/files/prerequisites.ts'
import { readEdition } from '../src/host/files/artifacts.ts'

const read = (source: string) => ({ tool: 'read_material', args: { source } })
const write = (name: string, body: string) => ({ tool: 'write_document', args: { name, body } })
const seed = {
  kind: 'task.start' as const,
  agentId: 'default',
  text: '先问我旗帜颜色，等我答复期间，先整理两份独立草稿。',
}
const first = '入口.md',
  second = '出口.txt'
const make = (prepareFiles: unknown[]) => ({
  tool: 'ask_user',
  args: { question: '旗帜用什么颜色？', prepare: '先独立整理两份引导。', prepareFiles },
})
const ask = make([first, second])

test('before and after a restart two separately scoped drafts stay available without supplying the answer', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'east.txt'), '东街口')
  writeFileSync(join(dir, 'west.txt'), '西门')
  const request = make([
    { name: first, from: ['east.txt'] },
    { name: second, from: ['west.txt'] },
  ])
  const a = await agent(
    t,
    (_, i) =>
      [
        request,
        read('east.txt'),
        read('west.txt'),
        write(first, '东街口'),
        write(second, '西门'),
        write('决定.txt', '猜红色'),
        write(first, '替换'),
        { text: '待选择颜色。' },
        read('west.txt'),
        { text: '已选青色，出口现在是西桥。' },
      ][i] ?? { text: '已确认。' },
  )
  const taskId = a.send({ ...seed, roots: [connectRoot(a.db, dir).id] }).taskId!
  const item = () => a.work.item(taskId)
  const get = () => item().turns[0]!
  const q = await until(() => get().requests.find((q) => q.preparation?.parked))
  const v = get()
  assert.ok(q)
  const drafts = q.preparation!.history[0]!.drafts!
  assert.deepEqual(
    drafts.map((d) => d.version),
    [1, 1],
    JSON.stringify(v.steps),
  )
  assert.equal(v.verified, undefined)
  assert.deepEqual(deliveryCandidates(a.db, v, 'file'), [])
  assert.equal(item().task.status, 'waiting')
  assert.equal(item().artifacts.length, 2)
  assert.equal(v.steps.filter((s) => s.status === 'error').length, 2)
  assert.equal(readEdition(a.db, taskId, drafts[0]!.artifactId!, 1).toString(), '东街口')
  assert.equal(readEdition(a.db, taskId, drafts[1]!.artifactId!, 1).toString(), '西门')
  assert.deepEqual(
    a.db.require('artifacts', drafts[0]!.artifactId!).editions[0]!.inputs?.map((i) => i.name),
    ['east.txt'],
  )
  await a.restart()
  writeFileSync(join(dir, 'west.txt'), '西桥')
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: v.id,
    requestId: q.id,
    revision: q.revision,
    answer: '青色',
  })
  const done = await a.result(taskId)
  const rows = done.requests[0]!.preparation!.history[0]!.drafts!
  assert.equal(rows[0]!.issue, undefined)
  assert.match(rows[1]!.issue!, /west\.txt.*换版/)
  const messages = JSON.stringify(a.calls[8]!.messages)
  assert.match(messages, /west\.txt.*换版/)
  assert.match(messages, /青色/)
  assert.deepEqual(
    deliveryCandidates(a.db, done, 'file').map((r) => r.artifact.name),
    [first],
  )
  assert.equal(item().artifacts.length, 2)
})

test('a response arriving while a second operation is generated drops only the stale action', async (t) => {
  const release = Promise.withResolvers<void>()
  const a = await agent(t, (r, i) => {
    if (i === 0) return ask
    if (i === 1) return write(first, '东街口')
    if (i === 2) return { ...write(second, '陈旧安排'), beforeHeaders: release.promise }
    return { text: JSON.stringify(r.messages).includes('保留入口稿') ? '已选靛蓝。' : '未收到' }
  })
  const taskId = a.send(seed).taskId!
  const current = () => a.work.item(taskId)
  await until(() => a.calls.length >= 3)
  const turn = current().turns[0]!
  const q = turn.requests[0]!
  try {
    a.send({
      kind: 'request.respond',
      taskId,
      turnId: turn.id,
      requestId: q.id,
      revision: q.revision,
      answer: '靛蓝，保留入口稿，出口不需要做了。',
    })
  } finally {
    release.resolve()
  }
  const done = await a.result(taskId)
  assert.equal(done.reply, '已选靛蓝。')
  assert.deepEqual(
    current().artifacts.map((f) => f.name),
    [first],
  )
  assert.ok(a.calls.at(-1)?.messages.some((m) => m.content?.includes('尚未保存')))
})

test('a manual preparation can name two local drafts without deciding, guessing a directory or depending on a sibling', async (t) => {
  const a = await agent(
    t,
    (_, i) =>
      [
        { tool: 'ask_user', args: { question: '旗帜用什么颜色？' } },
        write(first, '北侧'),
        write(second, '南侧'),
        { text: '两份方向稿已准备。' },
        { text: '青色。' },
      ][i] ?? { text: '完成。' },
  )
  const taskId = a.send({ ...seed, text: '问我旗帜用什么颜色。' }).taskId!
  const get = () => a.work.item(taskId).turns[0]!
  const q = await until(() => get().requests[0])
  const address = { taskId, turnId: get().id, requestId: q.id, revision: q.revision }
  const command = { kind: 'request.prepare' as const, ...address, text: '先分别记录两个方向。' }
  assert.throws(() => a.send({ ...command, prepareFiles: ['../bad.md', second] }), /文件名/)
  assert.throws(() => a.send({ ...command, prepareFiles: ['A.md', 'a.md'] }), /重复/)
  assert.throws(
    () => a.send({ ...command, prepareFiles: [{ name: first, from: [second] }, second] }),
    /独立/,
  )
  a.send({ ...command, prepareFiles: [first, second] })
  await until(() => get().requests[0]?.preparation?.parked)
  assert.deepEqual(
    get().requests[0]!.preparation!.history[0]!.drafts!.map((d) => d.version),
    [1, 1],
  )
  assert.equal(get().requests[0]!.answer, undefined)
  a.send({ kind: 'request.respond', ...address, answer: '青色' })
  assert.equal((await a.result(taskId)).status, 'done')
  assert.equal(a.work.item(taskId).artifacts.length, 2)
  assert.throws(
    () =>
      draftDeclarations(
        '只读',
        Array.from({ length: 9 }, (_, i) => i + '.txt'),
      ),
    /最多/,
  )
})

test('a missing or ambiguous source may not be used to narrow preparation evidence', async (t) => {
  const a = await agent(
    t,
    (_, i) =>
      [
        make([{ name: first, from: ['unseen.txt'] }, second]),
        write(first, '无来源'),
        write(second, '可独立写的内容'),
        { text: '还缺入口依据。' },
      ][i] ?? { text: '已确认。' },
  )
  const taskId = a.send(seed).taskId!
  const current = () => a.work.item(taskId)
  await until(() => current().turns[0]?.requests[0]?.preparation?.parked)
  assert.deepEqual(
    current().artifacts.map((f) => f.name),
    [second],
  )
  assert.match(current().turns[0]!.steps[1]!.summary, /unseen\.txt/)
  const turn = current().turns[0]!
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: turn.id,
    requestId: turn.requests[0]!.id,
    revision: 0,
    answer: '蓝色',
  })
  await a.result(taskId)
})

test('a premature summary gets one nudge for just the missing draft, then parks without inventing a receipt', async (t) => {
  for (const success of [true, false]) {
    const events = [
      ask,
      write(first, '东侧'),
      { text: '已经有两份了。' },
      ...(success ? [write(second, '西侧')] : []),
      { text: '两份都已保存。' },
      { text: '已选。' },
    ]
    const a = await agent(t, (_, i) => events[i] ?? { text: '无需再次请求。' })
    const taskId = a.send(seed).taskId!
    const item = () => a.work.item(taskId)
    const v = () => item().turns[0]!
    const q = await until(() => v().requests.find((q) => q.preparation?.parked))
    const last = q.preparation!.history.at(-1)!
    assert.ok(last.reminded)
    assert.ok(
      a.calls[3]!.messages.some(
        (m) =>
          typeof m.content === 'string' &&
          m.content.includes('还没有写入') &&
          m.content.includes(second) &&
          !m.content.includes(first),
      ),
    )
    assert.equal(a.calls.length, success ? 5 : 4)
    assert.deepEqual(
      item()
        .artifacts.map((f) => f.name)
        .sort(),
      (success ? [first, second] : [first]).sort(),
    )
    if (!success) assert.match(last.summary!, /尚未保存.*出口/)
    assert.equal(item().task.status, 'waiting')
    a.send({
      kind: 'request.respond',
      requestId: q.id,
      revision: q.revision,
      taskId,
      turnId: v().id,
      answer: '橘黄',
    })
    await a.result(taskId)
  }
})

test('refreshing a declared draft keeps its own inputs and new evidence without absorbing its sibling', async (t) => {
  const dir = temp(t)
  for (const [name, text] of [
    ['east.txt', '东街'],
    ['west.txt', '西门'],
    ['time.txt', '七点'],
  ] as const)
    writeFileSync(join(dir, name), text)
  const request = make([
    { name: first, from: ['east.txt'] },
    { name: second, from: ['west.txt'] },
  ])
  let id = '',
    previous = ''
  const a = await agent(
    t,
    (_, i) =>
      [
        request,
        read('east.txt'),
        read('west.txt'),
        write(first, '东街'),
        write(second, '西门'),
        { text: '等你答复。' },
        read(previous),
        // Rechecking both originals must not make an edit to the exit
        // depend on the unrelated entrance.
        read('east.txt'),
        read('time.txt'),
        read(id),
        {
          tool: 'write_document',
          args: { name: second, artifactId: id, version: 1, body: '西桥七点' },
        },
        { text: '出口和时间已更新。' },
      ][i] ?? { text: '结束。' },
  )
  const taskId = a.send({ ...seed, roots: [connectRoot(a.db, dir).id] }).taskId!
  const item = () => a.work.item(taskId)
  const q = await until(() => item().turns[0]?.requests.find((q) => q.preparation?.parked))
  id = q.preparation!.history[0]!.drafts![1]!.artifactId!
  previous = item().turns[0]!.steps.find((s) => s.reading?.resource.name === 'west.txt')!.reading!
    .resource.id
  await a.restart()
  writeFileSync(join(dir, 'west.txt'), '西桥')
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: item().turns[0]!.id,
    requestId: q.id,
    revision: q.revision,
    answer: '蓝色。只更新出口，补上 time.txt 的时间。',
  })
  const done = await a.result(taskId)
  const file = item().artifacts.find((f) => f.id === id)!
  assert.equal(file.version, 2, JSON.stringify(done.steps))
  assert.notEqual(done.steps[5]!.reading?.resource.id, previous)
  assert.match(JSON.stringify(a.calls[7]!.messages), /西桥/)
  assert.match(JSON.stringify(a.calls[7]!.messages), /旧编号/)
  assert.deepEqual(
    file.editions
      .at(-1)!
      .inputs?.map((i) => i.name)
      .sort(),
    ['time.txt', 'west.txt'],
  )
  assert.equal(item().artifacts.find((f) => f.name === first)!.version, 1)
  writeFileSync(join(dir, 'east.txt'), '东街新址')
  assert.deepEqual(changesTo(a.db, file.editions.at(-1)!.inputs, taskId), [])
})

const combinedText =
  '先问我什么时候集合。等我答复期间，先把楼层为“二楼”写到 floor.md，把东入口写到 east.txt，都是独立草稿。看 orig.txt 和 check.txt。只有同一班次和票号的放行为“同意”时才能生成 pass.txt。'
const meetingQuestion = (names: string[]) => ({
  tool: 'ask_user',
  args: { question: '什么时候集合？', prepare: '准备两份独立指引', prepareFiles: names },
})

test('an answer and a separate condition can coexist without gating independent drafts or authorizing a ticket', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'orig.txt'), '班次 B1 票号 C37\n')
  writeFileSync(join(dir, 'check.txt'), '班次 B1 票号 C37 放行 待核\n')
  const ticket = write('pass.txt', 'B1 C37 14:00')
  const events = [
    meetingQuestion(['floor.md', 'east.txt', 'pass.txt', 'invented.txt']),
    write('floor.md', '二楼'),
    ticket,
    write('invented.txt', '用户没有要求'),
    write('east.txt', '东入口'),
    { text: '两份指引已备好。' },
    read('orig.txt'),
    read('check.txt'),
    ticket,
    { text: '请补放行同意的记录。' },
    read('check.txt'),
    {
      tool: 'check_delivery',
      args: { source: 'check.txt', keys: ['B1', 'C37'], field: '放行', value: '同意' },
    },
    ticket,
    { text: '已办妥。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '停止。' })
  const taskId = app.send({ ...seed, roots: [connectRoot(app.db, dir).id], text: combinedText }).taskId!
  const item = () => app.work.item(taskId)
  const paused = await until(() => item().turns[0]?.requests.find((q) => q.preparation?.parked))
  const before = item().turns[0]!
  assert.match(before.prerequisite!.request, /同一班次和票号/)
  assert.doesNotMatch(before.prerequisite!.request, /二楼|east\.txt/)
  assert.throws(
    () =>
      app.send({
        kind: 'request.prepare',
        taskId,
        turnId: before.id,
        requestId: paused.id,
        revision: paused.revision,
        text: '再写一份',
        prepareFiles: ['pass.txt'],
      }),
    /前提/,
  )
  const corrected = prematureClaim(before, '已生成 pass.txt')!
  assert.match(corrected, /floor\.md/)
  assert.match(corrected, /east\.txt/)
  assert.doesNotMatch(corrected, /未生成文件|已生成 pass/)
  assert.deepEqual(
    before.expected?.filter((f) => f.awaitingEvidence).map((f) => f.name),
    ['pass.txt'],
  )
  assert.equal(before.verified, undefined)
  assert.deepEqual(
    item()
      .artifacts.map((a) => a.name)
      .sort(),
    ['east.txt', 'floor.md'],
  )
  assert.ok(!app.calls[0]!.tools?.some((t) => t.function.name === 'write_document'))
  assert.ok(app.calls[1]!.tools?.some((t) => t.function.name === 'write_document'))
  await app.restart()
  app.send({
    kind: 'request.respond',
    taskId,
    turnId: before.id,
    requestId: paused.id,
    revision: paused.revision,
    answer: '14:00',
  })
  const waiting = await app.result(taskId)
  assert.equal(waiting.outcome?.state, 'partial', JSON.stringify(waiting.steps))
  assert.equal(waiting.verified, undefined)
  assert.equal(waiting.prerequisite?.proof, undefined)
  assert.deepEqual(
    waiting.expected?.filter((f) => f.state === 'pending').map((f) => f.name),
    ['pass.txt'],
  )
  assert.equal(item().artifacts.length, 2)
  assert.doesNotMatch(waiting.reply, /样稿/)
  assert.ok(!app.calls[8]!.tools?.some((t) => t.function.name === 'write_document'))
  await app.restart()
  writeFileSync(join(dir, 'check.txt'), '班次 B1 票号 C37 放行 同意\n')
  app.send({ kind: 'task.send', taskId, text: '检查记录补齐了，继续。' })
  const final = await app.result(taskId)
  assert.equal(final.outcome?.state, 'delivered', JSON.stringify(final.steps))
  assert.equal(final.continueFrom, before.id)
  const context = JSON.stringify(app.calls[10]!.messages)
  assert.match(context, /answers 是用户已经给出的答复/)
  assert.match(context, /workspace_files.*按路径重读/)
  assert.match(context, /14:00/)
  assert.doesNotMatch(JSON.stringify(app.calls[0]!.messages), /answers 是用户已经给出的答复/)
  assert.deepEqual(final.prerequisite?.proof?.keys, ['B1', 'C37'])
  assert.equal(final.verified?.name, 'pass.txt')
  assert.deepEqual(
    item()
      .artifacts.map((a) => a.name)
      .sort(),
    ['east.txt', 'floor.md', 'pass.txt'],
  )
  assert.ok(item().artifacts.every((a) => a.editions.length === 1))
  assert.equal(app.calls.length, events.length)
})

test('a global hold or an unnamed preparation cannot be narrowed by the agent', async (t) => {
  for (const text of [
    combinedText + '没有依据前不要生成任何文件。',
    '先问我什么时候集合。等我答复期间，先核对一下材料。只有同一班次和票号的放行为“同意”时才能生成 pass.txt。',
    '先问我什么时候集合。等我答复期间，先把二楼写到 pass.txt 草稿。只有同一班次和票号的放行为“同意”时才能生成 pass.txt。',
  ]) {
    const events = [
      meetingQuestion(['floor.md', 'pass.txt']),
      write('floor.md', '二楼'),
      write('pass.txt', '提前出件'),
      { text: '等待答复。' },
    ]
    const app = await agent(t, (_, i) => events[i] ?? { text: '待核对。' })
    const taskId = app.send({ ...seed, text }).taskId!
    const item = () => app.work.item(taskId)
    const q = await until(() => item().turns[0]?.requests.find((q) => q.preparation?.parked))
    const turn = item().turns[0]!
    assert.ok(turn.prerequisite, text)
    assert.ok(!app.calls[1]!.tools?.some((t) => t.function.name === 'write_document'), text)
    assert.equal(item().artifacts.length, 0, text)
    app.send({
      kind: 'request.respond',
      taskId,
      turnId: turn.id,
      requestId: q.id,
      revision: q.revision,
      answer: '一点',
    })
    assert.equal((await app.result(taskId)).outcome?.state, 'partial')
    assert.equal(item().artifacts.length, 0, text)
  }
})

test('when the answer arrives the agent can reuse only versions the host actually compared', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'east.txt'), '东街')
  const events = [
    read('east.txt'),
    make([{ name: first, from: ['east.txt'] }]),
    write(first, '东街'),
    { text: '等你确认颜色。' },
    { text: '沿用原来地点。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '结束。' })
  const taskId = a.send({ ...seed, roots: [connectRoot(a.db, dir).id] }).taskId!
  const view = () => a.work.item(taskId).turns[0]!
  const q = await until(() => view().requests.find((q) => q.preparation?.parked))
  const stable = /答复时已核对.*east\.txt.*版本未变/
  assert.doesNotMatch(decisionText(q), stable)
  await a.restart()
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: view().id,
    requestId: q.id,
    revision: q.revision,
    answer: '松绿',
  })
  const v = await a.result(taskId)
  const after = v.requests[0]!
  const basis = after.basis!
  assert.equal(basis.materials[0]?.policy, 'current')
  assert.match(JSON.stringify(a.calls[4]!.messages), stable)
  assert.doesNotMatch(decisionText({ ...after, basis: { ...basis, more: true } }), stable)
  assert.doesNotMatch(
    decisionText({ ...after, basis: { ...basis, changed: ['east.txt 已换版'] } }),
    stable,
  )
  const snapshot = { ...basis.materials[0]!, policy: 'snapshot' as const }
  assert.doesNotMatch(decisionText({ ...after, basis: { ...basis, materials: [snapshot] } }), stable)
  const partial = decisionText({
    ...after,
    basis: { ...basis, changed: ['west.txt 已换版'], more: true },
  })
  assert.match(partial, /west\.txt 已换版/)
  assert.match(partial, /未复验/)
})

test('a labelled user quote comes from the request and never authorizes an unseen file or a paraphrase', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'east.txt'), '门口领票')
  writeFileSync(join(dir, 'unused.txt'), '旁支')
  const events = [
    read('east.txt'),
    read('unused.txt'),
    make([
      { name: first, from: ['east.txt', '用户原话：不收押金'] },
      { name: second, from: ['用户原话: 备选座位在三排'] },
      { name: 'other.txt', from: ['用户原话：西侧领票'] },
      { name: 'pending.md', from: ['用户原话：missing.txt'] },
    ]),
    write(first, '门口领票，不收押金。'),
    write(second, '备选座位在三排'),
    write('other.txt', '西侧领票'),
    write('pending.md', '猜测'),
    { text: '等你确认。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '已收到。' })
  const taskId = a.send({
    ...seed,
    roots: [connectRoot(a.db, dir).id],
    text: '不收押金，备选座位在三排。其他资料见 east.txt 和 missing.txt。先问我颜色，等我回答期间准备独立草稿。',
  }).taskId!
  const view = () => a.work.item(taskId)
  const q = await until(() => view().turns[0]?.requests.find((r) => r.preparation?.parked))
  const { turns, artifacts } = view()
  assert.deepEqual(
    turns[0]!.steps.filter((s) => s.name === 'write_document').map((s) => s.status),
    ['done', 'done', 'error', 'error'],
  )
  assert.equal(artifacts.length, 2)
  assert.deepEqual(
    artifacts.find((a) => a.name === first)!.editions[0]!.inputs?.map((r) => r.name),
    ['east.txt'],
  )
  assert.equal(artifacts.find((a) => a.name === second)!.editions[0]!.inputs?.length ?? 0, 0)
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: turns[0]!.id,
    requestId: q.id,
    revision: q.revision,
    answer: '银色',
  })
  await a.result(taskId)
})
