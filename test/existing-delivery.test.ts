import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { adoptDocument } from '../src/host/files/adoptions.ts'
import { missingDeliveries } from '../src/host/files/expectations.ts'
import { deliveryCandidates, verifyDelivery } from '../src/host/files/verify.ts'
import { readEdition } from '../src/host/files/artifacts.ts'

const name = 'date.md'
const write = { tool: 'write_document', args: { name, body: '下午三点' } }
const read = { tool: 'read_material', args: { source: name } }
const first = { kind: 'task.start' as const, agentId: 'default', text: '创建 date.md，写下午三点。' }
const use = (artifactId: string, version = 2) => ({
  artifactId,
  version,
  quote: '五点',
  reason: '正文已写五点，和改后的要求相同。',
})
const goal = '请核对 date.md，若已经是五点就沿用当前版。'

test('a complete reading followed by explicit reuse can settle a failed duplicate and later human correction', async (t) => {
  let artifactId = ''
  const a = await agent(
    t,
    (_, i) =>
      [
        write,
        { text: '已保存。' },
        { ...write, args: { name, body: '下午五点' } },
        read,
        { tool: 'use_document', args: use(artifactId) },
        { text: '核对过了，直接沿用第 2 版。' },
      ][i] ?? { text: '没有另写。' },
  )
  const taskId = a.send(first).taskId!
  await a.result(taskId)
  artifactId = a.work.item(taskId).artifacts[0]!.id
  a.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: '下午五点' })
  await a.restart()
  a.send({ kind: 'task.send', taskId, text: goal, required: 'document' })
  const end = await a.result(taskId)
  assert.equal(end.verified?.reused?.artifactId, artifactId, JSON.stringify(end.steps))
  assert.equal(end.verified?.version, 2)
  assert.equal(end.outcome?.state, 'delivered', JSON.stringify(end.outcome))
  assert.equal(end.steps[0]?.status, 'error')
  assert.equal(end.steps[2]?.name, 'use_document')
  assert.ok(!a.calls[2]!.tools?.some((x) => x.function.name === 'use_document'))
  assert.ok(a.calls[4]!.tools?.some((x) => x.function.name === 'use_document'))
  assert.equal(a.calls.length, 6)
  assert.equal(a.work.item(taskId).artifacts[0]!.editions.length, 2)
  assert.equal(readEdition(a.db, taskId, artifactId, 2).toString(), '下午五点')
  assert.deepEqual(missingDeliveries(a.db, end), [])
  const fork = a.send({ kind: 'task.branch', taskId, mode: 'fork', fromTurn: end.id }).taskId!
  const copy = a.work.item(fork)
  const local = copy.turns.at(-1)!.verified?.reused?.artifactId
  assert.notEqual(local, artifactId)
  assert.equal(local, copy.artifacts[0]!.id)
  assert.equal(readEdition(a.db, fork, local!, 2).toString(), '下午五点')
  const fresh = { ...end, verified: undefined }
  a.send({ kind: 'artifact.edit', taskId, artifactId, version: 2, text: '十点' })
  verifyDelivery(a.db, fresh)
  assert.equal(fresh.status, 'failed')
  assert.match(fresh.error!, /有变化/)
  assert.equal(fresh.verified, undefined)
  assert.equal(a.work.item(taskId).turns.at(-1)?.verified?.version, 2)
})

test('reading is not acceptance. Version, scope, proof, quotation and complete read remain mandatory', async (t) => {
  const a = await agent(
    t,
    (_, i) => [write, { text: '已保存。' }, read, { text: '只读过。' }][i] ?? { text: '不再操作。' },
  )
  const taskId = a.send(first).taskId!
  await a.result(taskId)
  const artifactId = a.work.item(taskId).artifacts[0]!.id
  a.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: '下午五点' })
  a.send({ kind: 'task.send', taskId, text: goal })
  const end = await a.result(taskId)
  assert.equal(end.verified, undefined)
  assert.equal(deliveryCandidates(a.db, end, 'file').length, 0)
  const args = use(artifactId)
  assert.throws(() => adoptDocument(a.db, { ...end, steps: [] }, args), /完整/)
  assert.throws(() => adoptDocument(a.db, { ...end, taskId: 'other' }, args), /当前/)
  assert.throws(() => adoptDocument(a.db, end, use(artifactId, 1)), /当前/)
  assert.throws(() => adoptDocument(a.db, end, { ...args, quote: '六点' }), /原文/)
  assert.throws(
    () => adoptDocument(a.db, { ...end, prerequisite: { request: '需凭证' } }, args),
    /当前/,
  )
  assert.throws(
    () => adoptDocument(a.db, { ...end, expected: [{ name, state: 'pending', after: 2 }] }, args),
    /当前/,
  )
  const ok = { ...end }
  adoptDocument(a.db, ok, args)
  assert.equal(deliveryCandidates(a.db, ok, 'file').length, 1)
  assert.equal(deliveryCandidates(a.db, { ...ok, revision: ok.revision + 1 }, 'file').length, 0)
  assert.equal(deliveryCandidates(a.db, { ...ok, attempt: ok.attempt + 1 }, 'file').length, 0)
})

test('a request to save a single verbatim passage checks bytes before creating even the first version', async (t) => {
  const exact = '第 2 站，向西。\n  等  三分钟！'
  const send = (body: string) => ({ tool: 'write_document', args: { name: 'route.txt', body } })
  const a = await agent(
    t,
    (_, i) =>
      [send(exact.replace('，', '\n')), send(exact), { text: '已保存。' }][i] ?? {
        text: '请核对原文。',
      },
  )
  const id = a.send({
    ...first,
    text: '请将“' + exact + '”保存到 route.txt，内容只有路线和时间，不要写标题。请保留原文。',
  }).taskId!
  const v = await a.result(id)
  assert.equal(v.steps[0]?.status, 'error')
  assert.match(v.steps[0]!.summary, /原文/)
  assert.equal(v.steps[1]?.status, 'done')
  assert.equal(v.outcome?.state, 'delivered', v.error)
  assert.equal(v.prerequisite, undefined)
  const [file] = a.work.item(id).artifacts
  assert.equal(file?.editions.length, 1)
  assert.equal(v.verified?.hash, file!.editions[0]!.resource.hash)
  assert.equal(readEdition(a.db, id, file!.id, 1).toString(), exact)
})

test('a failed exact copy remains open through restart. A changed requirement can supersede it', async (t) => {
  let write = true
  const a = await agent(t, () => {
    if (!write) return { text: '已保存。' }
    write = false
    return { tool: 'write_document', args: { name: 'way.md', body: '二楼 西口' } }
  })
  const id = a.send({ ...first, text: '把「二楼，西口」原样写入 way.md。' }).taskId!
  const v = await a.result(id)
  assert.equal(v.steps[0]?.status, 'error')
  assert.equal(a.work.item(id).artifacts.length, 0)
  assert.equal(v.verified, undefined)
  assert.equal(v.expected?.[0]?.state, 'pending')
  await a.restart()
  assert.equal(a.work.item(id).turns[0]?.expected?.[0]?.state, 'pending')
  write = true
  a.send({ kind: 'task.send', taskId: id, text: '要求不变，接着办。' })
  const repeat = await a.result(id)
  assert.equal(repeat.continueFrom, v.id)
  assert.ok(v.expected?.[0]?.verbatimHash)
  assert.equal(repeat.expected?.[0]?.verbatimHash, v.expected?.[0]?.verbatimHash)
  assert.equal(repeat.steps[0]?.status, 'error')
  assert.equal(a.work.item(id).artifacts.length, 0)
  write = true
  a.send({ kind: 'task.send', taskId: id, text: '继续保存到 way.md，原要求不变。' })
  const named = await a.result(id)
  assert.equal(named.expected?.[0]?.verbatimHash, v.expected?.[0]?.verbatimHash)
  assert.equal(named.steps[0]?.status, 'error')
  assert.equal(a.work.item(id).artifacts.length, 0)
  write = true
  a.send({ kind: 'task.send', taskId: id, text: '接着办，本次不用保留原文，请改写成口语。' })
  const revised = await a.result(id)
  assert.equal(revised.continueFrom, named.id)
  assert.equal(revised.expected?.[0]?.verbatimHash, undefined)
  assert.equal(revised.verified?.name, 'way.md')
  assert.equal(a.work.item(id).artifacts.length, 1)
})

test('a quoted whole text can include imperative words, punctuation and repeated spaces', async (t) => {
  const body = 'Keep  this, verbatim.  Do not translate!'
  const a = await agent(t, (_, i) =>
    i === 0 ? { tool: 'write_document', args: { name: 'motto.txt', body } } : { text: 'Done.' },
  )
  const id = a.send({ ...first, text: 'Save "' + body + '" verbatim to motto.txt.' }).taskId!
  const r = await a.result(id)
  assert.ok(r.expected?.[0]?.verbatimHash)
  assert.equal(r.verified?.hash, r.expected?.[0]?.verbatimHash)
  assert.equal(a.work.item(id).artifacts[0]?.version, 1)
})

test('quoted conditions, titles and instructions to rewrite do not claim the entire body', async (t) => {
  const a = await agent(t, () => ({ text: '先核对。' }))
  for (const text of [
    '把“沿街入口”保存到 note.txt，原文保留两字即可。',
    '把“沿街入口”作为标题保存到 note.txt，保留原文，下面加一段简介。',
    '将“沿街入口”保存到 note.txt，不要保留原文，改成口语。',
    '将“沿街入口”保存到 note.txt，保留原文并附上翻译。',
    '将“原样保存”保存到 note.txt，改写成一句提醒。',
    '把“沿街入口”和“后门”原样写入 note.txt。',
    '保存到 note.txt，原文里的“入口”只是参考。',
    '只有检验为“通过”才写入 note.txt，保留原文。',
  ]) {
    const id = a.send({ ...first, text }).taskId!
    const v = await a.result(id)
    assert.ok(!v.expected?.some((f) => 'verbatimHash' in f), text)
  }
})
