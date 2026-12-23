import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { connectRoot, attach } from '../src/host/files/resources.ts'
import { summarize, differences } from '../src/protocol/judgments.ts'
import { prepareReview } from '../src/host/runtime/review.ts'
import { decisionGap, recordDecisions } from '../src/host/runtime/judgments.ts'
import { evidence } from '../src/host/runtime/evidence.ts'

const file = 'bins.tsv'
const data =
  '箱码\t容量\t搬运费\nH5\t9\t8.01\nP2\t17\t9.99\nB3\t21\t13.28\nF7\t10\t18.72\nG0\t7\t1.00\n'
const task = {
  kind: 'task.start',
  agentId: 'default',
  text: '按项目约定分类 bins.tsv，每箱理由、数量和搬运费小计。',
} as const
const first = {
  column: '容量',
  op: '>=' as const,
  value: '15',
  yes: '快运',
  no: '常规',
  exceptions: [{ id: 'H5', group: '快运' }],
}
const second = { ...first, value: '10', exceptions: [{ id: 'P2', group: '常规' }] }
const read = { tool: 'read_material', args: { source: file } }
function decide(rule: typeof first, heading: string) {
  return { tool: 'record_decisions', args: { source: file, rule, heading, total: '搬运费' } }
}
test('a deferred project guide must be opened before it can be used as a decision basis', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, file), data)
  writeFileSync(
    join(dir, 'AGENTS.md'),
    '通知 FN-27  容量至少 15 快运，H5 例外快运。\n' + '其他说明'.repeat(1350),
  )
  const a = await agent(
    t,
    (_, i) =>
      [
        read,
        decide(first, '通知 FN-27'),
        { tool: 'read_material', args: { source: 'AGENTS.md', query: '容量' } },
        decide(first, '通知 FN-27'),
      ][i] ?? { text: '表已核对' },
  )
  const id = a.send({ ...task, roots: [connectRoot(a.db, dir).id] }).taskId!
  const turn = await a.result(id)
  assert.equal(turn.guides![0]!.limited, true)
  assert.match(turn.steps[1]!.summary, /先用 read_material/)
  assert.equal(turn.steps[3]?.status, 'done', JSON.stringify(turn.steps))
  assert.equal(turn.judgments?.current.basis?.resourceId, turn.guides![0]!.resource.id)
})

test('one immutable per-ID record renders group counts, exact amounts and all changes independent of provider prose', async (t) => {
  const dir = temp(t)
  const guide = join(dir, 'AGENTS.md')
  writeFileSync(join(dir, file), data)
  writeFileSync(guide, '通知 FN-27\n容量至少 15 快运，其他常规，H5 例外快运。')
  const a = await agent(
    t,
    (_, i) =>
      [
        read,
        decide(first, '通知 FN-27'),
        { text: '都常规，99 件' },
        read,
        decide(second, '通知 VM-82'),
        { text: '只变了一项。' },
        {
          text: JSON.stringify({
            verdict: 'passed',
            reason: '已核对',
            source: 'S1',
            quote: '通知 VM-82',
          }),
        },
      ][i] ?? { text: '不会到这里' },
  )
  const roots = [connectRoot(a.db, dir).id]
  const taskId = a.send({ ...task, roots }).taskId!
  const before = await a.result(taskId)
  assert.match(before.reply, /^通知 FN-27/)
  const basis = 'AGENTS.md · ' + before.guides![0]!.resource.hash.slice(0, 10)
  const request = { source: file, basis, rule: first, heading: '通知 FN-27' }
  assert.equal(
    recordDecisions(a.db, before, request).current.basis?.resourceId,
    before.guides![0]!.resource.id,
  )
  assert.throws(() => recordDecisions(a.db, before, { ...request, basis: basis + '0' }), /已读材料/)
  assert.throws(
    () => recordDecisions(a.db, before, { ...request, heading: data.split('\n')[0] }),
    /表格标题/,
  )
  assert.doesNotMatch(before.reply, /99 件/)
  assert.deepEqual(summarize(before.judgments!.current).groups, [
    { group: '快运', count: 3, cents: 3128 },
    { group: '常规', count: 2, cents: 1972 },
  ])
  writeFileSync(guide, '通知 VM-82\n容量至少 10 快运，其余常规，P2 例外常规。')
  a.send({
    kind: 'task.send',
    taskId,
    text: '与上一版相比逐箱重判，给出所有变化与每组搬运费。',
    review: true,
  })
  const after = await a.result(taskId)
  assert.equal(after.review?.status, 'passed', JSON.stringify(after.review))
  assert.match(after.reply, /^通知 VM-82/)
  assert.match(after.reply, /分组变化 3 项/)
  assert.equal(after.reply.match(/→/g)?.length, 3)
  assert.equal(after.reply.includes('只变了一项'), false)
  const list = after.judgments!
  const attemptedOverride = recordDecisions(a.db, after, {
    source: file,
    rule: second,
    previousRule: { ...first, value: '9999' },
    previousBasis: 'made-up prior',
  })
  assert.deepEqual(attemptedOverride.previous?.rows, before.judgments?.current.rows)
  assert.equal(attemptedOverride.priorTurn, before.id)
  assert.deepEqual(differences(list.previous!, list.current), [
    { id: 'H5', from: '快运', to: '常规' },
    { id: 'P2', from: '快运', to: '常规' },
    { id: 'F7', from: '常规', to: '快运' },
  ])
  assert.deepEqual(summarize(list.current).groups, [
    { group: '常规', count: 3, cents: 1900 },
    { group: '快运', count: 2, cents: 3200 },
  ])
  assert.equal(list.current.rows.length, new Set(list.current.rows.map((x) => x.id)).size)
  assert.equal(after.review?.coverage?.sources.length, 3)
  const req = JSON.stringify(a.calls.at(-1)!.messages)
  for (const s of ['FN-27', 'VM-82', '21', '18.72', 'history', 'current']) assert.ok(req.includes(s), s)
  // The reviewer may claim every line is fine. Dropping one direction is rejected before inference.
  const bad = await prepareReview(a.db, after, after.reply.replace(/- F7.*→.*/, ''), 32000)
  assert.ok('status' in bad && bad.status === 'inconclusive' && bad.reason?.includes('不一致'))
  const altered = structuredClone(after)
  altered.judgments!.current.rows[1]!.group = '快运'
  assert.match(decisionGap(a.db, altered)!, /不一致/)
  writeFileSync(guide, '通知 NW-92')
  assert.match(decisionGap(a.db, after)!, /换版/)
})
const decision = (id: string, group = '常规') => ({ id, group, reason: '约定内' })
test('semantic judgments can patch only missing rows, with no duplicate, foreign or ambiguous IDs', async (t) => {
  const tool = (ids: string[]) => ({
    tool: 'record_decisions',
    args: { source: '1', items: ids.map((x) => decision(x)) },
  })
  const a = await agent(
    t,
    (_, i) =>
      [tool(['H5', 'B3', 'G0']), { text: '三件' }, tool(['F7', 'P2']), { text: '重复十件' }][i] ?? {
        text: '结束',
      },
  )
  const fileId = attach(a.db, file, Buffer.from(data)).id
  const r = await a.result(a.send({ ...task, files: [fileId] }).taskId!)
  assert.equal(r.outcome?.state, 'replied', JSON.stringify(r.outcome))
  assert.deepEqual(
    r.judgments?.current.rows.map((x) => x.id),
    ['H5', 'P2', 'B3', 'F7', 'G0'],
  )
  assert.match(r.reply, /常规 5/)
  assert.doesNotMatch(r.reply, /重复十件|三件/)
  assert.match(JSON.stringify(a.calls[2]), /P2、F7/)
  for (const bad of [['H5', 'H5'], ['X1']])
    assert.throws(
      () => recordDecisions(a.db, r, { source: '1', items: bad.map((x) => decision(x)) }),
      /重复或不在/,
    )
  assert.throws(
    () => recordDecisions(a.db, r, { source: '1', rule: first, heading: '无关标题' }),
    /逐字/,
  )
  const missing = r.judgments!.current
  assert.deepEqual(
    differences(missing, {
      ...missing,
      rows: [...missing.rows.slice(1), { id: 'D9', line: 7, group: '快运', reason: '加急' }],
    }),
    [
      { id: 'H5', from: '常规', to: undefined },
      { id: 'D9', from: undefined, to: '快运' },
    ],
  )
})
for (const mode of ['prose', 'no prior', 'uncertain', 'incomplete']) {
  test(
    'insufficient comparisons and unresolved judgments never become a quoted pass · ' + mode,
    async (t) => {
      const a = await agent(t, (_, i) => {
        if (mode !== 'prose' && !i)
          return {
            tool: 'record_decisions',
            args: {
              source: '1',
              items: ['H5', 'P2', 'B3', 'F7', 'G0']
                .slice(0, mode === 'incomplete' ? 4 : 5)
                .map((x, j) => ({
                  ...decision(x),
                  uncertain: mode === 'uncertain' && j === 1 ? '标识不清' : undefined,
                })),
            },
          }
        return {
          text: JSON.stringify({ verdict: 'passed', reason: '已核对', source: 'S1', quote: '搬运费' }),
        }
      })
      const fileId = attach(a.db, file, Buffer.from(data)).id
      const r = await a.result(
        a.send({
          ...task,
          files: [fileId],
          text: task.text + (mode === 'no prior' ? '与上一版比较。' : ''),
          review: true,
        }).taskId!,
      )
      assert.equal(r.review?.status, 'inconclusive', JSON.stringify(r.review))
      assert.match(
        r.review!.reason!,
        mode === 'incomplete'
          ? /G0/
          : mode === 'uncertain'
            ? /P2/
            : mode === 'prose'
              ? /逐项/
              : /上一版/,
      )
      assert.ok(
        !a.calls.some((c) =>
          c.messages.some((m) => JSON.stringify(m.content).includes('只返回一个简短 JSON')),
        ),
      )
      assert.ok(evidence(a.db, r).materials.has(fileId))
    },
  )
}

test('a final complete record yields the exact list without an extra generation and leaves follow-ups usable', async (t) => {
  const a = await agent(t, (_, i) =>
    i === 0
      ? { tool: 'record_decisions', args: { source: '1', rule: first, total: '搬运费', final: true } }
      : { text: '下一步可以安排发运。' },
  )
  const fileId = attach(a.db, file, Buffer.from(data)).id
  const taskId = a.send({ ...task, files: [fileId] }).taskId!
  const r = await a.result(taskId)
  assert.equal(r.status, 'done', JSON.stringify(r))
  assert.match(r.reply, /快运 3/)
  assert.equal(a.calls.length, 1)
  a.send({ kind: 'task.send', taskId, text: '接下来可以做什么？' })
  const next = await a.result(taskId)
  assert.match(next.reply, /安排发运/)
  assert.equal(a.calls.length, 2)
})
test('an invented caption cannot override totals or force the model to resubmit its decisions', async (t) => {
  const a = await agent(t, () => ({
    tool: 'record_decisions',
    args: { source: '1', rule: first, total: '搬运费', final: true, heading: '汇总 300 项' },
  }))
  const fileId = attach(a.db, file, Buffer.from(data)).id
  const turn = await a.result(a.send({ ...task, files: [fileId] }).taskId!)
  assert.equal(turn.status, 'done')
  assert.equal(turn.judgments?.current.rows.length, 5)
  assert.equal(turn.judgments?.current.heading, undefined)
  assert.doesNotMatch(turn.reply, /300 项/)
  assert.match(turn.reply, /快运 3/)
  assert.equal(a.calls.length, 1)
})
test('an explicitly requested heading still needs its source even when the rows are correct', async (t) => {
  const a = await agent(t, (_, i) => ({
    tool: 'record_decisions',
    args: {
      source: '1',
      rule: first,
      total: '搬运费',
      final: true,
      heading: i ? '发运表 808' : '无出处的标题',
    },
  }))
  const fileId = attach(a.db, file, Buffer.from(data)).id
  const turn = await a.result(
    a.send({ ...task, text: task.text + '首行逐字写「发运表 808」。', files: [fileId] }).taskId!,
  )
  assert.equal(turn.steps[0]?.status, 'error')
  assert.match(turn.reply, /^发运表 808/)
  assert.equal(a.calls.length, 2)
})

test('final cannot skip the file the person explicitly requested', async (t) => {
  const a = await agent(t, (_, i) =>
    i === 0
      ? { tool: 'record_decisions', args: { source: '1', rule: first, total: '搬运费', final: true } }
      : i === 1
        ? { tool: 'write_document', args: { name: '运单.md', body: '快运 H5、P2、B3\n常规 F7、G0' } }
        : { text: '已交付。' },
  )
  const fileId = attach(a.db, file, Buffer.from(data)).id
  const r = await a.result(
    a.send({ ...task, files: [fileId], text: task.text + ' 另存为 运单.md。' }).taskId!,
  )
  assert.equal(r.status, 'done', JSON.stringify(r))
  assert.equal(r.verified?.name, '运单.md')
  assert.equal(a.calls.length, 3)
})

test('two unrelated materials alone are not two comparable revisions', async (t) => {
  const a = await agent(t, () => ({ text: '两版完全一样。' }))
  const files = ['调试说明.md', '交货地点.txt'].map(
    (name, i) => attach(a.db, name, Buffer.from('输入记录' + i)).id,
  )
  const x = await a.result(
    a.send({
      kind: 'task.start',
      agentId: 'default',
      files,
      text: '合同交期和上一版相比有变化吗？',
      review: true,
    }).taskId!,
  )
  assert.equal(x.review?.status, 'inconclusive')
  assert.match(x.review!.reason!, /两个版本/)
})
