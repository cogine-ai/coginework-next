import { missingFragments } from '../src/protocol/learning.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import { temp } from './helpers.ts'
import { envelope } from '../src/protocol/commands.ts'
import { localOwner } from '../src/host/store.ts'

const before = '先列图案，再列颜色',
  after = '先列颜色，再列图案'
const quote = '顺序错了，请改为' + after
const suggestion = {
  before,
  after,
  sample: '颜色是赭红，图案为帆船。',
  criterion: '检查颜色是否在图案前面。',
}
const method = {
  kind: 'method.save',
  revision: 0,
  name: '印花标签',
  description: '给样布做标签',
  instructions: before + '。保留布料批次。',
  agentId: 'default',
  enabled: true,
} as const
async function prepare(t: TestContext, local = false, mode = 'different') {
  const a = await agent(
    t,
    ({ messages }) => {
      const all = messages.map((m) => m.content).join(' ')
      if (all.includes('corrections'))
        return { text: JSON.stringify(mode === 'skip' ? { skip: true } : suggestion) }
      if (all.includes('松柏')) return { text: all.includes(before) ? '松柏·鹅黄' : '鹅黄·松柏' }
      if (all.includes('赭红'))
        return { text: mode === 'same' ? '帆船' : all.includes(before) ? '帆船·赭红' : '赭红·帆船' }
      return { text: '蓝色、蕨叶。' }
    },
    local,
  )
  const methodId = a.send(method).entityId!
  async function correction(text = quote, roots: string[] = [], revision = 1) {
    const taskId = a.send({
      kind: 'task.start',
      agentId: 'default',
      methodId,
      methodRevision: revision,
      text: '蕨叶纹，蓝色。内部批次七号。',
      roots,
    }).taskId!
    assert.equal((await a.result(taskId)).status, 'done')
    a.send({ kind: 'task.send', taskId, text })
    const turn = await a.result(taskId)
    assert.equal(turn.status, 'done', turn.error)
    return turn
  }
  return { ...a, correction, methodId }
}
test('two independent corrections create a local blind comparison, acceptance pauses only pinned schedules and preserves history', async (t) => {
  const a = await prepare(t, true)
  const first = await a.correction()
  assert.equal(first.lesson, undefined)
  const second = await a.correction('请改成先列颜色，再列图案')
  const lesson = second.lesson
  assert.ok(
    lesson?.comparison,
    JSON.stringify({ outcome: second.outcome, coaching: a.db.list('coaching'), lesson }),
  )
  assert.equal(lesson.evidence[0].turnId, first.id)
  const result = await a.result(lesson.comparison.taskId)
  const proof = result.experiment
  assert.equal(proof?.previous, '帆船·赭红', JSON.stringify(result))
  assert.equal(proof.proposed, '赭红·帆船')
  assert.equal(a.calls.length, 7)
  for (const call of a.calls.slice(4)) {
    assert.ok(!call.tools?.length)
    assert.doesNotMatch(JSON.stringify(call), /七号|蕨叶/)
  }
  for (const call of a.calls.slice(5)) {
    assert.equal(call.messages.at(-1)?.content, suggestion.sample)
    assert.doesNotMatch(JSON.stringify(call), /帆船·赭红|检查颜色|顺序错了/)
  }
  const m = a.db.require('methods', a.methodId)
  assert.equal(m.revision, 1)
  const schedules = [1, undefined].map(
    (methodRevision) =>
      a.send({
        kind: 'schedule.save',
        name: '打印标签',
        revision: 0,
        agentId: m.agentId,
        methodId: m.id,
        methodRevision,
        text: '给新样布做标签。',
        timezone: 'UTC',
        enabled: true,
        cron: '0 8 * * *',
      }).entityId!,
  )
  const action = {
    kind: 'method.decide',
    taskId: second.taskId,
    turnId: second.id,
    revision: 1,
    comparisonId: result.id,
    choice: 'accept',
  } as const
  assert.throws(() => a.send({ ...action, comparisonId: first.id }), /比较/)
  const request = envelope(a.db.identity, action)
  assert.equal(a.work.dispatch(localOwner, request).revision, 2)
  assert.equal(a.work.dispatch(localOwner, request).revision, 2)
  assert.equal(a.db.require('methods', m.id).instructions, after + '。保留布料批次。')
  assert.deepEqual(
    schedules.map((id) => a.db.require('schedules', id).enabled),
    [false, true],
  )
  await a.restart()
  assert.equal(a.db.require('turns', second.id).lesson?.saved, 2)
  assert.equal(a.send({ ...method, methodId: m.id, revision: 2 }).revision, 3)
  assert.equal(a.db.require('methods', m.id).instructions, m.instructions)
  assert.equal(a.db.require('versions', m.id + '_2').revision, 2)
})
test('a non-Ollama provider waits, identical results cannot be accepted and new samples supersede old trials', async (t) => {
  const a = await prepare(t, false, 'same')
  await a.correction()
  const second = await a.correction()
  assert.ok(second.lesson)
  assert.equal(second.lesson.comparison, undefined)
  assert.equal(a.calls.length, 4)
  const ref = { taskId: second.taskId, turnId: second.id, revision: 1 }
  const run = { kind: 'method.compare', ...ref } as const
  const accept = { kind: 'method.decide', ...ref, choice: 'accept' } as const
  const one = await a.result(a.send(run).taskId!)
  assert.equal(one.experiment?.reason, 'same')
  assert.throws(() => a.send({ ...accept, comparisonId: one.id }), /比较/)
  const two = await a.result(a.send({ ...run, sample: '松柏图案，底色鹅黄。' }).taskId!)
  assert.equal(two.experiment?.proposed, '鹅黄·松柏')
  assert.equal(a.calls.length, 9)
  assert.throws(() => a.send({ ...accept, comparisonId: one.id }), /比较/)
  a.send({ ...method, methodId: a.methodId, revision: 1, instructions: '改用全新的方法' })
  assert.throws(() => a.send({ ...accept, comparisonId: two.id }), /版本/)
  assert.equal(a.db.require('methods', a.methodId).instructions, '改用全新的方法')
})
test('one-offs, repeated instructions on one task, and other folders or versions are independent', async (t) => {
  const a = await prepare(t, false, 'skip')
  await a.correction('仅限这次，' + quote)
  await a.correction(quote + '，批次是 483')
  assert.equal(a.db.list('coaching').length, 0)
  const first = await a.correction()
  const other = await a.correction(quote, [connectRoot(a.db, temp(t)).id])
  assert.equal(other.lesson, undefined)
  a.send({ kind: 'task.send', taskId: first.taskId, text: quote, methodId: a.methodId })
  assert.equal((await a.result(first.taskId)).lesson, undefined)
  a.send({ ...method, revision: 1, methodId: a.methodId })
  assert.equal((await a.correction(quote, [], 2)).lesson, undefined)
  const second = await a.correction(quote, [], 2)
  const ref = { taskId: second.taskId, turnId: second.id, revision: 2 }
  const one = await a.result(a.send({ kind: 'method.compare', ...ref }).taskId!)
  assert.equal(one.experiment?.reason, 'no_change')
  a.send({ kind: 'method.decide', ...ref, choice: 'dismiss' })
  assert.equal((await a.correction(quote, [], 2)).lesson, undefined)
  assert.equal(a.db.require('methods', a.methodId).revision, 2)
})

test('show literal lost details without treating a simple reorder as missing evidence', () => {
  const e = {
    sourceTask: 'a',
    sourceTurn: 'b',
    draft: { ...suggestion, sample: '江碧在六楼讨论新一季的花卉规划，涉及 57 个区域。' },
    previous: '江碧-六楼-讨论新一季的花卉规划，涉及 57 个区域。',
    proposed: '六楼-江碧-讨论新一季的花卉规划，涉及 57 个区域。',
  }
  assert.deepEqual(missingFragments(e), [])
  assert.deepEqual(missingFragments({ ...e, proposed: '六楼-江碧-开会，涉及157个区域。' }), [
    '讨论新一季的花卉规划',
    '57',
  ])
})
