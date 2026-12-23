import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import { changeIntent } from '../src/host/continuation.ts'
import { compareStates } from '../src/host/runtime/changes.ts'
import { decisionGap } from '../src/host/runtime/judgments.ts'
import { renderChanges } from '../src/protocol/judgments.ts'

const items = [
  { id: '东场', base: '河', prior: '湖' },
  { id: '西场', base: '枫', update: '禾' },
  { id: '北场', base: '青' },
]
for (const relation of ['replace', 'amend'] as const) {
  test('same raw assignment, different relation · ' + relation, async (t) => {
    const app = await agent(
      t,
      (_, i) =>
        [
          { text: '东场：湖，西场：枫，北场：青。' },
          { tool: 'compare_states', args: { items, relation, layout: 'current', final: true } },
        ][i] ?? { text: '这行不应覆盖核对结果。' },
    )
    const taskId = app.send({
      kind: 'task.start',
      agentId: 'default',
      text: '东场河，西场枫，北场青，第一份安排把东场改湖。列出安排。',
    }).taskId!
    const prior = await app.result(taskId)
    app.send({
      kind: 'task.send',
      taskId,
      text:
        '通知二' +
        (relation === 'replace' ? '完全取代' : '补充') +
        '通知一，西场改禾。相对上轮只列变化的场和现在的值。',
    })
    const next = await app.result(taskId)
    assert.equal(next.continueFrom, prior.id)
    assert.ok(app.calls[1]!.tools?.some((t) => t.function.name === 'compare_states'))
    assert.equal(next.status, 'done', next.error)
    assert.equal(
      next.reply,
      (relation === 'replace' ? '东场　河\n' : '') + '西场　禾',
      JSON.stringify(next.steps),
    )
    assert.equal(next.outcome?.remaining.length, 0)
    assert.equal(app.calls.length, 2)
    for (const [text, want] of [
      ['整份替换，并非补充。对比变化。', 'replace'],
      ['这是补充，不是取代。只列有变化的。', 'amend'],
      ['不是补充，是整份取代。谁变了？', 'replace'],
      ['Show changes. This is a supplement, not a replacement.', 'amend'],
      ['没有整份取代。对比变化。', undefined],
      ['这是补充而非取代，只看有哪些变化。', 'amend'],
      ['通知是整份替换而非增补，谁换人了？', 'replace'],
      ['Show what changed. This is an amendment rather than a replacement.', 'amend'],
      ['请补充一句比较两种色彩的说明。', undefined],
      ['请替换标题为「天气变化」，保留原文。', undefined],
    ])
      assert.equal(changeIntent({ ...next, text: text! }), want, text)
    assert.throws(
      () =>
        compareStates(app.db, next, {
          items: items.map((s) => (s.id === '西场' ? { ...s, base: '青' } : s)),
          relation,
          layout: 'current',
        }),
      /西场.*原始依据/,
    )
    assert.throws(
      () =>
        compareStates(app.db, next, {
          items: items.map((s) => (s.id === '西场' ? { ...s, prior: '湖' } : s)),
          relation,
          layout: 'pairs',
        }),
      /西场.*此前依据/,
    )
    assert.throws(
      () =>
        compareStates(app.db, next, {
          items,
          relation: relation === 'amend' ? 'replace' : 'amend',
          layout: 'current',
        }),
      /整份替换/,
    )
  })
}

test('rebuilds current and historical states from an overwritten notice, using the original row quantities', async (t) => {
  const dir = temp(t)
  writeFileSync(
    join(dir, 'fleet.tsv'),
    '船号\t件数\t分区\nG1\t11\t南\nG4\t36\t南\nG7\t15\t北\nG8\t21\t南\n',
  )
  writeFileSync(join(dir, 'patch.txt'), 'G1 分北。G7 分南。')
  const rows = [
    { id: 'G1', base: '南', prior: '北' },
    { id: 'G4', base: '南', update: '北' },
    { id: 'G7', base: '北', prior: '南' },
    { id: 'G8', base: '南' },
  ]
  const args = {
    items: rows,
    layout: 'groups' as const,
    relation: 'replace' as const,
    source: 'fleet.tsv',
    detailColumn: '件数',
    final: true,
  }
  const read = (source: string) => ({ tool: 'read_material', args: { source } })
  const app = await agent(
    t,
    (_, i) =>
      [
        read('fleet.tsv'),
        read('patch.txt'),
        { text: '都是南。' },
        { tool: 'compare_states', args },
        read('patch.txt'),
        { tool: 'compare_states', args: { ...args, items: rows.slice(1) } },
        { tool: 'compare_states', args },
      ][i] ?? { text: '无变化。' },
  )
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '看 fleet.tsv 和临时安排 patch.txt，告诉我船号和分区。',
  }).taskId!
  const first = await app.result(taskId)
  assert.equal(first.reply, '都是南。')
  writeFileSync(join(dir, 'patch.txt'), 'G4 分北。')
  app.send({
    kind: 'task.send',
    taskId,
    text: '已替换了 patch.txt。相对上一轮只列出分区变化的船号和件数，每个方向一行。',
  })
  const v = await app.result(taskId)
  assert.ok(v.changes, JSON.stringify(v.steps))
  assert.equal(v.status, 'done')
  assert.equal(v.changes.inputs.filter((x) => x.policy === 'history').length, 1)
  assert.equal(v.steps.filter((s) => s.status === 'error').length, 2)
  assert.equal(v.steps[0]!.summary, 'patch.txt 已有新版本，请重新读取。')
  assert.match(v.steps[2]!.summary, /G1/)
  const input = JSON.stringify(app.calls[3]!.messages)
  assert.match(input, /按相对路径读取当前版.*patch\.txt/)
  assert.doesNotMatch(input, /按相对路径读取当前版[^。]*fleet\.tsv/)
  assert.doesNotMatch(JSON.stringify(app.calls[0]!.messages), /按相对路径读取当前版/)
  assert.equal(v.reply, '北 → 南　G1（11）\n南 → 北　G4（36）、G7（15）')
  assert.equal(v.reply, renderChanges(v.changes))
  assert.equal(decisionGap(app.db, v, true), undefined)
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        items: rows.map((r) => (r.id === 'G7' ? { ...r, update: '南' } : r)),
      }),
    /只在旧版/,
  )
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        items: rows.map((r) => (r.id === 'G4' ? { ...r, prior: '北' } : r)),
      }),
    /G4.*此前依据/,
  )
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        items: rows.map((r) => (r.id === 'G1' ? { id: r.id, base: r.base } : r)),
      }),
    /G1.*旧材料/,
  )
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        valueColumn: '分区',
        items: rows.map((r) => (r.id === 'G1' ? { ...r, base: '北' } : r)),
      }),
    /G1.*原表/,
  )
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        items: rows.map((r) => (r.id === 'G4' ? { ...r, update: '东' } : r)),
      }),
    /G4.*最新依据/,
  )
  assert.throws(() => compareStates(app.db, v, { ...args, items: rows.concat(rows[0]!) }), /唯一/)
  for (const slot of ['prior', 'update']) {
    const target = slot === 'prior' ? 'G1' : 'G4'
    assert.throws(
      () =>
        compareStates(app.db, v, {
          ...args,
          items: rows.map((row) => (row.id === target ? { ...row, [slot]: row.base } : row)),
        }),
      new RegExp(target + '.*依据'),
    )
  }
  writeFileSync(join(dir, 'patch.txt'), 'G4 分南。')
  assert.match(decisionGap(app.db, v, true)!, /换版/)
})

test('an unsupported prose comparison gets at most one chance to attach the evidence. A current-only request stays direct', async (t) => {
  const app = await agent(t, () => ({ text: '还需要核对。' }))
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '原安排按甲组，后续临时改到乙。',
  }).taskId!
  await app.result(taskId)
  app.send({ kind: 'task.send', taskId, text: '请用这条完全替代之前的更改，跟上一轮相比有哪些变化？' })
  const next = await app.result(taskId)
  assert.equal(next.outcome?.state, 'partial')
  assert.match(next.decisionGap!, /核对/)
  assert.equal(app.calls.length, 3)
  app.send({ kind: 'task.send', taskId, text: '只看当前的替换内容，不要对比前后变化。' })
  await app.result(taskId)
  assert.equal(app.calls.length, 4)
  assert.ok(!app.calls.at(-1)?.tools?.some((t) => t.function.name === 'compare_states'))
})

test('a derived classification keeps the last effective group and quantities independent, even when the ID is in column two', async (t) => {
  const dir = temp(t)
  writeFileSync(
    join(dir, 'sets.tsv'),
    '地区\t档号\t份数\t标注\t校验\n西\tAX2\t12\t全\t否\n西\tAX20\t8\t全\t是\n东\tAX8\t5\t全\t是\n东\tAX9\t3\t缺\t是\n',
  )
  const groups = ['入组', '留置', '入组', '留置']
  const ids = ['AX2', 'AX20', 'AX8', 'AX9']
  const initial = {
    tool: 'record_decisions',
    args: {
      key: '档号',
      source: 'sets.tsv',
      items: ids.map((id, i) => ({
        id,
        group: groups[i],
        reason: i < 2 ? '临时安排' : '按标注和校验',
      })),
      final: true,
    },
  }
  const rows = [
    { id: 'AX2', base: '留置' },
    { id: 'AX20', base: '入组' },
    { id: 'AX8', base: '入组', update: '留置' },
    { id: 'AX9', base: '留置', update: '入组' },
  ]
  const compare = {
    relation: 'replace' as const,
    layout: 'groups' as const,
    source: 'sets.tsv',
    valueColumn: '份数',
    items: rows,
    final: true,
  }
  const events = [
    { tool: 'read_material', args: { source: 'sets.tsv' } },
    initial,
    { tool: 'compare_states', args: compare },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '从头核对。' })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '按 sets.tsv 逐项分类。标注全且校验是才能入组，其余留置。临时安排 AX2 入组，AX20 留置。',
  }).taskId!
  const v1 = await app.result(taskId)
  assert.ok(v1.judgments, JSON.stringify(v1.steps))
  app.send({
    kind: 'task.send',
    taskId,
    text: '整份替换临时安排，AX8 留置，AX9 入组。只列出相比上次变化的档号和份数，按方向。',
  })
  const v2 = await app.result(taskId)
  assert.equal(
    v2.reply,
    '入组 → 留置　AX2（12）、AX8（5）\n留置 → 入组　AX20（8）、AX9（3）',
    JSON.stringify(v2.steps),
  )
  assert.equal(v2.changes?.items[0]?.prior, '入组')
  assert.throws(
    () =>
      compareStates(app.db, v2, {
        ...compare,
        items: rows.map((row, i) => ({ ...row, base: ['12', '8', '5', '3'][i]! })),
      }),
    /原规则/,
  )
  assert.throws(
    () =>
      compareStates(app.db, v2, {
        ...compare,
        items: rows.map((row) => (row.id === 'AX20' ? { ...row, prior: '入组' } : row)),
      }),
    /上一轮/,
  )
  assert.throws(() => compareStates(app.db, v2, { ...compare, key: '地区' }), /不是唯一/)
})

test('literal assignments can be joined on a unique non-leading column and similar IDs do not collide', async (t) => {
  const dir = temp(t)
  writeFileSync(
    join(dir, 'stores.tsv'),
    '站点\t编号\t责任人\n东\tTT3\t于琪\n东\tTT32\t平芬\n西\tTT4\t高成\n',
  )
  const rows = [
    { id: 'TT3', base: '于琪', prior: '何叶' },
    { id: 'TT32', base: '平芬', update: '闫平' },
    { id: 'TT4', base: '高成' },
  ]
  const args = {
    source: 'stores.tsv',
    items: rows,
    relation: 'replace' as const,
    layout: 'pairs' as const,
    final: true,
  }
  const events = [
    { tool: 'read_material', args: { source: 'stores.tsv' } },
    { text: '核完了。' },
    { tool: 'compare_states', args },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '核对。' })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '看 stores.tsv，临时安排 TT3 改何叶。这三人现在是谁？',
  }).taskId!
  await app.result(taskId)
  app.send({
    kind: 'task.send',
    taskId,
    text: '新通知取代临时安排。TT32 改闫平。只列上轮相比变化的人。',
  })
  const v = await app.result(taskId)
  assert.equal(v.reply, 'TT3　何叶 → 于琪\nTT32　平芬 → 闫平', JSON.stringify(v.steps))
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        items: rows.map((r, i) => ({ ...r, base: rows[(i + 1) % rows.length]!.base })),
      }),
    /TT3.*原表记录/,
  )
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        items: rows.map((r) => (r.id === 'TT3' ? { ...r, update: '闫平' } : r)),
      }),
    /TT3.*最新依据/,
  )
  assert.throws(
    () =>
      compareStates(app.db, v, {
        ...args,
        items: rows.map((r) => (r.id === 'TT3' ? { ...r, base: '平芬' } : r)),
      }),
    /原表/,
  )
})

test('identical failed comparisons stop without attaching a speculative answer', async (t) => {
  const args = {
    items: [{ id: 'N3', base: '蓝', update: '绿' }],
    relation: 'replace',
    layout: 'pairs',
    final: true,
  }
  const a = await agent(t, (_, i) => (i === 0 ? { text: 'N3 蓝' } : { tool: 'compare_states', args }))
  const taskId = a.send({ kind: 'task.start', agentId: 'default', text: 'N3 蓝色。记录。' }).taskId!
  await a.result(taskId)
  a.send({ kind: 'task.send', taskId, text: '新安排整份替代，N2 改绿。列出相比上一轮的变化。' })
  const v = await a.result(taskId)
  assert.equal(v.changes, undefined)
  assert.equal(v.outcome?.state, 'partial')
  assert.equal(v.steps.filter((s) => s.name === 'compare_states').length, 2)
  assert.match(v.reply, /停止/)
  assert.equal(a.calls.length, 4)
})

test('a request for comparative prose in a supplement does not demand a record-level reconciliation', async (t) => {
  const a = await agent(t, (_, i) => ({ text: i ? '青色偏冷，橙色偏暖。' : '配色说明。' }))
  const taskId = a.send({ kind: 'task.start', agentId: 'default', text: '给我一行配色说明。' }).taskId!
  await a.result(taskId)
  a.send({ kind: 'task.send', taskId, text: '请补充一句比较两种色彩的说明。' })
  const next = await a.result(taskId)
  assert.equal(a.calls.length, 2)
  assert.equal(next.decisionGap, undefined)
  assert.equal(next.outcome?.state, 'replied')
  assert.ok(!a.calls.at(-1)?.tools?.some((t) => t.function.name === 'compare_states'))
})
