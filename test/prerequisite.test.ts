import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { connectRoot, describeResource, readResource } from '../src/host/files/resources.ts'
import { conditionalOutput } from '../src/host/files/prerequisites.ts'

const read = (source: string) => ({ tool: 'read_material', args: { source } })
const write = { tool: 'write_document', args: { name: 'gate.txt', body: '箱号 RN5 托单 MT-552 东门' } }
const request =
  '看清点单 picks.txt 和签收记录 scan.txt。只有同一箱号和托单的签收状态为“已核准”，才能生成 gate.txt。缺了凭据先不要出件，只告诉我缺什么。'
const proof = {
  tool: 'check_delivery',
  args: { source: 'late.txt', keys: ['RN5', 'MT-552'], value: '已核准' },
}
const identifiers = '箱号 RN5 托单 MT-552 东门\n'
const approvals = 'RN5 / MT-552 / 已核准\n'
const bad = 'RN5 / MT-5520 / 已核准\nRN52 / MT-552 / 已核准\nRN5 / MT-552 / 未核准\n'

test('an explicit delivery condition is separate from a choice, a text-only question and an ordinary output', () => {
  for (const text of [
    request,
    '没依据就先别交付。只有原件齐备才能生成 pass.pdf',
    '先问我集合时间。只有同一班次和票号的放行为“同意”才能写 pass.txt。',
    '先问我几点出发，只有检查为“通过”才能生成清单。',
    'Ask me first about the meeting time. Only issue the form if approved. Create the permit only after inspection.',
    'Do not issue a permit until the certificate is present.',
    '若不符合就不要出图。',
    '仅在同一订单状态为“确认”时，生成 note.md。',
    '只有名单上的签收为“是”时，交付 gate.txt。',
    '等同一借阅号有“还清”记录再写 return.txt。',
    '当且仅当签收为“收到”时制作出站证 slip.md。',
    '仅当回执标为“通过”，请导出取件卡。',
    '只有依据齐备才可以写卡片。否则只告诉我缺哪项，不要生成任何文件。',
  ])
    assert.equal(conditionalOutput(text), true, text)
  for (const text of [
    '等我选完颜色再写到 pick.md。',
    '先问我，只有我确认后才能生成 pick.txt。',
    '先问我几点开门。等我回复后再写 pass.txt。',
    '请生成 quick.md。',
    '请生成 list.md，内容只有日期和站点，不要写标题。',
    '导出班表。没有手机号的同事不要写电话。',
    '如果单子上没有付款凭证，填“未付”，不要写空。请生成 pay.md。',
    '请写 memo.md，如果有备注就写上，没有就不要写。',
    '如果没有日期就不要生成日期字段，写一份草稿给我。',
    'Create a note only once, do not repeat.',
    '请生成 summary.md，只有日期和姓名，别写进原件。',
    '没有日期的行不要写入汇总清单，导出 list.csv。',
    '如果没有明确写，就请说明情况。',
    '找出没有签收的人。',
    '照之前的要求继续，没有新的事就不要再做。',
    '如果材料不足，只给建议，不要再写。',
    '如果不能提供建议就算了。',
    '无需另做文件，告诉我哪些不合格。',
    'How many cases were booked without a deposit?',
    '只补查未通过的项目，禁止写入。',
  ])
    assert.equal(conditionalOutput(text), false, text)
})

test('missing evidence leaves the result pending without a writing retry. A later input after restart can finish it once', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'picks.txt'), identifiers)
  writeFileSync(join(dir, 'scan.txt'), bad)
  const events = [
    read('picks.txt'),
    read('scan.txt'),
    { text: '缺同箱同托单的核准记录。' },
    read('late.txt'),
    proof,
    write,
    { text: '已交付。' },
    { text: 'gate.txt 已交付完毕，没有新的待办事项。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '额外调用' })
  const { taskId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: request,
    required: 'document',
  })
  const first = await app.result(taskId!)
  assert.equal(app.calls.length, 3)
  const waiting = JSON.stringify(app.calls[2]!.messages)
  assert.match(waiting, /只问缺项.*指定对象.*不列备选.*破例/)
  assert.equal(first.status, 'done', first.error)
  assert.equal(first.outcome?.state, 'partial')
  assert.match(first.outcome!.remaining[0]!.detail, /依据/)
  assert.equal(app.work.item(taskId!).artifacts.length, 0)
  assert.ok(app.calls.every((c) => !c.tools?.some((t) => t.function.name === 'write_document')))
  await app.restart()
  writeFileSync(join(dir, 'late.txt'), approvals)
  app.send({ kind: 'task.send', taskId: taskId!, text: '复核单已补齐，麻烦接着办。' })
  const end = await app.result(taskId!)
  assert.equal(end.continueFrom, first.id)
  assert.deepEqual(end.prerequisite?.proof?.keys, proof.args.keys, JSON.stringify(end.steps))
  assert.equal(end.outcome?.state, 'delivered', JSON.stringify(end.outcome))
  assert.deepEqual(end.outcome?.remaining, [])
  const files = app.work.item(taskId!).artifacts
  assert.equal(files.length, 1)
  assert.equal(files[0]!.editions.length, 1)
  assert.equal(readResource(app.db, files[0]!.editions[0]!.resource).toString(), write.args.body)
  assert.ok(app.calls[5]!.tools?.some((t) => t.function.name === 'write_document'))
  const receipt = JSON.stringify(app.calls[6]!.messages)
  assert.ok(receipt.includes(files[0]!.id))
  assert.match(receipt, /用户.*文件名和依据.*内部编号/)
  await app.restart()
  app.send({ kind: 'task.send', taskId: taskId!, text: '照之前的要求继续，没有新的事就不要再做。' })
  const closed = await app.result(taskId!)
  assert.equal(closed.prerequisite, undefined)
  assert.equal(closed.continueFrom, end.id)
  assert.equal(closed.outcome?.state, 'replied')
  assert.match(closed.reply, /已交付完毕/)
  assert.equal(app.work.item(taskId!).artifacts[0]!.editions.length, 1)
  assert.ok(!app.calls.at(-1)!.tools?.some((t) => t.function.name === 'check_delivery'))
  assert.equal(app.calls.length, events.length)
})

test('a tool omitted from the prompt cannot publish early or combine unrelated records', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'picks.txt'), identifiers)
  writeFileSync(join(dir, 'scan.txt'), bad)
  const events = [
    read('picks.txt'),
    read('scan.txt'),
    { ...proof, args: { ...proof.args, source: 'scan.txt' } },
    { ...proof, args: { ...proof.args, source: 'scan.txt', keys: ['RN5'] } },
    write,
    { text: '缺有效记录。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '不应再次请求文件。' })
  const { taskId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: request,
  })
  const t1 = await app.result(taskId!)
  assert.equal(app.work.item(taskId!).artifacts.length, 0)
  assert.equal(t1.prerequisite?.proof, undefined)
  assert.equal(app.calls.length, events.length)
  assert.equal(t1.outcome?.state, 'partial')
  assert.ok(t1.steps.some((s) => s.name === 'check_delivery' && s.status === 'error'))
})

test('a certificate replaced between checking and committing cannot be used', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'picks.txt'), identifiers)
  writeFileSync(join(dir, 'late.txt'), approvals)
  const events = [read('picks.txt'), read('late.txt'), proof, write, { text: '依据变化。' }]
  const app = await agent(t, (_, i) => {
    if (i === 3) writeFileSync(join(dir, 'late.txt'), bad)
    return events[i] ?? { text: '凭据无效。' }
  })
  const { taskId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: request,
  })
  const end = await app.result(taskId!)
  assert.equal(app.work.item(taskId!).artifacts.length, 0)
  assert.ok(
    end.steps.some((s) => s.name === 'check_delivery' && s.status === 'done'),
    JSON.stringify(end.steps),
  )
  assert.notEqual(end.outcome?.state, 'delivered')
  assert.equal(end.prerequisite?.proof, undefined)
  assert.equal(app.calls.length, events.length)
})

test('a value in one column never certifies a neighbouring field or a different key', async (t) => {
  const dir = temp(t)
  writeFileSync(
    join(dir, 'ledger.tsv'),
    '票号\t组别\t装车\t点收\nTZ-12\tH6\t完成\t未完成\nTZ-12\tH60\t完成\t完成\n',
  )
  const verify = {
    tool: 'check_delivery',
    args: { source: 'ledger.tsv', keys: ['TZ-12', 'H6'], value: '完成' },
  }
  const events = [
    read('ledger.tsv'),
    verify,
    { ...verify, args: { ...verify.args, keys: ['TZ-12'], field: '装车' } },
    write,
    { text: '已生成 gate.txt。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '不应再试。' })
  const task = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '核对 ledger.tsv，只有 TZ-12 H6 的“装车”和“点收”都为“完成”才写 gate.txt。否则先不要生成。',
  }).taskId!
  const result = await app.result(task)
  assert.equal(result.outcome?.state, 'partial', JSON.stringify(result.steps))
  assert.equal(result.prerequisite?.proof, undefined)
  assert.equal(app.work.item(task).artifacts.length, 0)
  assert.match(result.reply, /未生成/)
  assert.equal(app.calls.length, events.length)
})

test('two requirements can use separate originals while sharing one identity, and both follow the receipt', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'stock.txt'), '箱号 RN5 托单 MT-552 东门\n')
  writeFileSync(join(dir, 'a.txt'), 'RN5 MT-552 检验 良好\n')
  writeFileSync(join(dir, 'b.csv'), '箱号,托单,状态\nRN5,MT-5520,签收\nRN5,MT-552,签收\n')
  const args = { source: 'a.txt', keys: proof.args.keys, value: '良好' }
  const both = { ...args, additional: [{ source: 'b.csv', field: '状态', value: '签收' }] }
  const events = [
    read('stock.txt'),
    read('a.txt'),
    read('b.csv'),
    { tool: 'check_delivery', args },
    { tool: 'check_delivery', args: { ...both, value: '检验 良好' } },
    { tool: 'check_delivery', args: both },
    write,
    { text: '已交付。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '没有其他操作。' })
  const task = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '看 stock.txt 和 a.txt、b.csv。只有同一箱号和托单同时有检验“良好”和状态“签收”的记录才生成 gate.txt。',
  }).taskId!
  const v = await app.result(task)
  const gaps = v.steps.filter((s) => s.name === 'check_delivery' && s.status === 'error')
  assert.equal(gaps.length, 2, JSON.stringify(v.steps))
  assert.match(gaps[0]!.summary, /签收.*additional/)
  assert.match(gaps[1]!.summary, /良好.*value.*字段名.*field/)
  assert.ok(!app.calls[5]!.tools?.some((t) => t.function.name === 'write_document'))
  assert.equal(v.prerequisite?.proof?.facts?.length, 2, JSON.stringify(v.steps))
  assert.equal(v.outcome?.state, 'delivered')
  const ed = app.work.item(task).artifacts[0]!.editions[0]!
  assert.deepEqual(ed.inputs?.map((s) => s.name).sort(), ['a.txt', 'b.csv', 'stock.txt'])
})

test('a second source can repeat the same keys without a retry, but cannot narrow or replace them', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'dispatch.txt'), identifiers)
  writeFileSync(join(dir, 'check.tsv'), '箱号\t批号\t封箱\nRN5\tMT-552\t通过\n')
  writeFileSync(join(dir, 'load.tsv'), '箱号\t批号\t装运\nRN5\tMT-552\t就绪\nRN5\tMT-5520\t就绪\n')
  const claim = (keys: string[]) => ({
    tool: 'check_delivery',
    args: {
      source: 'check.tsv',
      keys: ['RN5', 'MT-552'],
      field: '封箱',
      value: '通过',
      additional: [{ source: 'load.tsv', keys, field: '装运', value: '就绪' }],
    },
  })
  const events = [
    read('dispatch.txt'),
    read('check.tsv'),
    read('load.tsv'),
    claim(['RN5', 'MT-5520']),
    claim(['RN5']),
    claim([' MT-552 ', 'RN5']),
    write,
    { text: '已交付。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '没有其他操作。' })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '查 dispatch.txt、check.tsv、load.tsv。只有同一箱号和批号的封箱为“通过”并且装运为“就绪”时，才能生成 gate.txt。',
  }).taskId!
  const end = await a.result(taskId)
  const checks = end.steps.filter((s) => s.name === 'check_delivery')
  assert.deepEqual(
    checks.map((s) => s.status),
    ['error', 'error', 'done'],
    JSON.stringify(checks),
  )
  assert.deepEqual(end.prerequisite?.proof?.keys, ['RN5', 'MT-552'])
  for (const rejected of checks.slice(0, 2)) assert.match(rejected.summary, /同一组完整标识/)
  assert.deepEqual(
    end.prerequisite?.proof?.facts?.map((f) => f.value),
    ['通过', '就绪'],
  )
  assert.equal(end.outcome?.state, 'delivered')
  assert.equal(a.calls.length, events.length)
})

test('a frozen method carries a condition into a short invocation, then accepts a supplement even after the method is edited', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'picks.txt'), identifiers)
  writeFileSync(join(dir, 'scan.txt'), bad)
  const instructions =
    '只有同一箱号和托单的签收结论为“已核准”，才能生成文件。否则只告诉我缺什么，不要生成任何文件。'
  const events = [
    read('picks.txt'),
    read('scan.txt'),
    write,
    { text: '还缺签收。' },
    read('late.txt'),
    proof,
    write,
    { text: '已交付。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '不再补做。' })
  const method = {
    kind: 'method.save' as const,
    agentId: 'default',
    revision: 0,
    enabled: true,
    name: '执单',
    description: '核对交接记录',
    instructions,
  }
  const methodId = a.send(method).entityId!
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '请按约定办理 picks.txt 和 scan.txt。',
    methodId,
    methodRevision: 1,
  }).taskId!
  const first = await a.result(taskId)
  assert.equal(first.outcome?.state, 'partial', JSON.stringify(first.steps))
  assert.equal(a.work.item(taskId).artifacts.length, 0)
  a.send({ ...method, methodId, revision: 1, instructions: '按新版的要求。' })
  await a.restart()
  writeFileSync(join(dir, 'late.txt'), approvals)
  a.send({ kind: 'task.send', taskId, text: '补件到了。' })
  const ready = await a.result(taskId)
  assert.equal(ready.continueFrom, first.id)
  assert.equal(ready.outcome?.state, 'delivered', JSON.stringify(ready.steps))
  assert.equal(ready.verified?.name, 'gate.txt')
  assert.match(ready.prerequisite!.request, /已核准/)
  assert.equal(a.work.item(taskId).artifacts.length, 1)
  assert.ok(a.calls.at(-1)!.messages.some((m) => m.content?.includes('已核准')))
})

test('verifying a condition alone cannot count as delivery without a named output', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'late.txt'), approvals)
  const a = await agent(
    t,
    (_, i) => [read('late.txt'), proof, { text: '已核对。' }][i] ?? { text: '还没出件。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '只有 late.txt 中 RN5 MT-552 的记录为“已核准”才生成一张凭条。',
  }).taskId!
  const v = await a.result(taskId)
  assert.ok(v.prerequisite?.proof, JSON.stringify(v.steps))
  assert.equal(v.outcome?.state, 'partial')
  assert.match(v.outcome!.remaining[0]!.detail, /尚未生成/)
})

test('a composite match cannot drop one dimension even when only one record remains', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'picks.txt'), identifiers)
  writeFileSync(join(dir, 'scan.txt'), 'RN5 / 已核准\n')
  const events = [
    read('picks.txt'),
    read('scan.txt'),
    { tool: 'check_delivery', args: { source: 'scan.txt', keys: ['RN5'], value: '已核准' } },
    write,
    { text: '缺少托单。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '没有其他操作。' })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: request,
  }).taskId!
  const result = await app.result(taskId)
  assert.equal(result.outcome?.state, 'partial', JSON.stringify(result.steps))
  assert.equal(result.prerequisite?.proof, undefined)
  assert.equal(app.work.item(taskId).artifacts.length, 0)
})

for (const [file, data, field] of [
  ['单据.tsv', '编号\t类目\t送达\t装载\nT4\tM8\t未完毕\t完毕\n', undefined],
  ['单据.tsv', '编号\t类目\t送达\t装载\nT4\tM8\t未完毕\t完毕\n', '装载'],
  ['单据.txt', 'T4 M8 送达 未完毕 装载 完毕\n', '送达'],
  ['单据.txt', 'T4 M8 送达 未完毕 装载 完毕\n', '装载'],
  ['单据.txt', 'T4 M8 送达：未完毕，装载：完毕\n', undefined],
] as const)
  test(
    'a later value on the same row cannot certify the named field · ' + file + ' · ' + field,
    async (t) => {
      const dir = temp(t)
      writeFileSync(join(dir, file), data)
      const events = [
        read(file),
        { tool: 'check_delivery', args: { source: file, keys: ['T4', 'M8'], field, value: '完毕' } },
        write,
        { text: '缺少送达凭据。' },
      ]
      const app = await agent(t, (_, i) => events[i] ?? { text: '无其他操作。' })
      const taskId = app.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [connectRoot(app.db, dir).id],
        text: '只有 ' + file + ' 中 T4 M8 的送达为“完毕”才生成 gate.txt。',
      }).taskId!
      const result = await app.result(taskId)
      assert.equal(result.outcome?.state, 'partial', JSON.stringify(result.steps))
      assert.equal(result.prerequisite?.proof, undefined)
      assert.equal(app.work.item(taskId).artifacts.length, 0)
    },
  )

test('an explicitly requested preview stays marked in the conversation and cannot be downloaded as a result', async (t) => {
  const a = await agent(t, (_, i) =>
    i === 0 ? write : { text: '入场单：RN5 · 托单待补。缺核准凭据。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: request + ' 缺件时也请先给我看文字样稿。',
  }).taskId!
  const first = await a.result(taskId)
  assert.equal(first.outcome?.state, 'partial')
  assert.match(first.reply, /^样稿 · 仅供核对.*未生成文件。\n\n入场单：RN5/u)
  assert.ok(a.calls[0]!.messages.some((m) => m.content?.includes('文字答复里给出')))
  assert.equal(first.verified, undefined)
  assert.equal(a.work.item(taskId).artifacts.length, 0)
  a.send({ kind: 'task.send', taskId, text: '请继续，这次不要再给样稿。' })
  const next = await a.result(taskId)
  assert.ok(next.prerequisite)
  assert.doesNotMatch(next.reply, /样稿 · 仅供核对/)
})

test('confirming an extra printed detail on the order does not turn that order into its own approval', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'origin.txt'), '货箱 V3 票号 C5 卸货口 二楼\n')
  writeFileSync(join(dir, 'seal.txt'), '货箱 V3 票号 C5 核验 一致\n')
  const ask = (source: string) => ({
    tool: 'check_delivery',
    args: {
      keys: ['V3', 'C5'],
      source: 'seal.txt',
      value: '一致',
      additional: [{ source, value: '二楼' }],
    },
  })
  const a = await agent(
    t,
    (_, i) =>
      [
        read('origin.txt'),
        read('seal.txt'),
        ask('seal.txt'),
        ask('origin.txt'),
        { tool: 'write_document', args: { name: 'pick.txt', body: 'V3 C5 二楼' } },
        { text: '已保存。' },
      ][i] ?? { text: '资料不全。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '核对 origin.txt 与 seal.txt。同一货箱和票号的核验为“一致”才能生成 pick.txt，写上编号和二楼。',
  }).taskId!
  const done = await a.result(taskId)
  assert.equal(done.steps[2]!.status, 'error')
  assert.equal(done.steps[3]!.status, 'done', JSON.stringify(done.steps))
  assert.equal(done.outcome?.state, 'delivered')
  assert.equal(done.prerequisite?.proof?.inputs.length, 2)
})

for (const [labelled, caption] of [
  [true, '写'],
  [false, '写'],
  [true, '凭条上写'],
  [false, '文件内请列出'],
] as const) {
  test(
    'an original provides the requested print detail without claiming its own clearance, labels ' +
      labelled +
      ' ' +
      caption,
    async (t) => {
      const dir = temp(t)
      writeFileSync(join(dir, 'bag.txt'), '行李 A73 牌号 EP-15 取件窗口 榆树北窗\n')
      writeFileSync(join(dir, 'test.txt'), '行李 A73 牌号 EP-15 核对 允许\n')
      const check = (source: string, value: string) => ({
        tool: 'check_delivery',
        args: {
          keys: ['A73', 'EP-15'],
          source: 'test.txt',
          field: '核对',
          value: '允许',
          additional: [{ source, field: labelled ? '取件窗口' : undefined, value }],
        },
      })
      const events = [
        read('bag.txt'),
        read('test.txt'),
        check('test.txt', '榆树北窗'),
        check('bag.txt', '榆树南窗'),
        check('bag.txt', '榆树北窗'),
        { tool: 'write_document', args: { name: 'note.txt', body: 'A73 EP-15 榆树北窗' } },
        { text: '可取。' },
      ]
      const a = await agent(t, (_, i) => events[i] ?? { text: '还缺材料。' })
      const taskId = a.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [connectRoot(a.db, dir).id],
        text:
          '核对 bag.txt 和 test.txt。只有同一行李和牌号的核对为“允许”，才生成 note.txt，' +
          caption +
          '行李、牌号和取件窗口。',
      }).taskId!
      const result = await a.result(taskId)
      const checks = result.steps.filter((s) => s.name === 'check_delivery')
      assert.deepEqual(
        checks.map((s) => s.status),
        ['error', 'error', 'done'],
        JSON.stringify(checks),
      )
      assert.equal(result.outcome?.state, 'delivered')
      assert.deepEqual(result.prerequisite?.proof?.keys, ['A73', 'EP-15'])
      assert.deepEqual(result.prerequisite?.proof?.inputs.map((f) => f.name).sort(), [
        'bag.txt',
        'test.txt',
      ])
      assert.deepEqual(
        result.prerequisite?.proof?.facts?.map((f) => f.value),
        ['允许', '榆树北窗'],
      )
    },
  )
}

test('extra fields on an approval cannot invent an independent order, even if the field is requested', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'inspection.txt'), '行李 A73 牌号 EP-15 核对 允许 取件窗口 榆树北窗\n')
  const events = [
    read('inspection.txt'),
    {
      tool: 'check_delivery',
      args: {
        source: 'inspection.txt',
        keys: ['A73', 'EP-15'],
        field: '核对',
        value: '允许',
        additional: [{ field: '取件窗口', value: '榆树北窗' }],
      },
    },
    { tool: 'write_document', args: { name: 'note.txt', body: 'A73 EP-15 榆树北窗' } },
    { text: '需要行李凭单。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '还没核实。' })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '查行李原单与 inspection.txt。只有同一行李和牌号的核对为“允许”，才生成 note.txt，写行李、牌号和取件窗口。',
  }).taskId!
  const v = await app.result(taskId)
  assert.equal(v.steps[1]!.status, 'error')
  assert.equal(v.outcome?.state, 'partial')
  assert.equal(app.work.item(taskId).artifacts.length, 0)
})

test('a copy of the evidence may never supply the independent target', async (t) => {
  const dir = temp(t)
  for (const path of ['a.txt', 'b.txt'])
    writeFileSync(join(dir, path), '货箱 V3 票号 C5 核验 一致 卸货口 二楼\n')
  const a = await agent(
    t,
    (_, i) =>
      [
        read('a.txt'),
        read('b.txt'),
        {
          tool: 'check_delivery',
          args: {
            keys: ['V3', 'C5'],
            source: 'a.txt',
            value: '一致',
            additional: [{ source: 'b.txt', value: '二楼' }],
          },
        },
        write,
        { text: '没有独立原单。' },
      ][i] ?? { text: '缺件。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '同一货箱和票号的核验为“一致”才能生成 gate.txt，写上编号和二楼。',
  }).taskId!
  const end = await a.result(taskId)
  assert.equal(end.prerequisite?.proof, undefined)
  assert.equal(a.work.item(taskId).artifacts.length, 0)
})

test('a field-name binding resolves to the actual IDs on both records and cannot mix different numbers', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'source.txt'), '编号 V8 库号 H55\n')
  writeFileSync(join(dir, 'confirm.tsv'), '编号\t库号\t复核\nV8\tH55\t入库\n')
  const verify = (id: string) => ({
    tool: 'check_delivery',
    args: {
      source: 'source.txt',
      keys: ['编号', '库号'],
      field: '编号',
      value: 'V8',
      additional: [
        { field: '库号', value: 'H55' },
        { source: 'confirm.tsv', field: '编号', value: id },
        { source: 'confirm.tsv', field: '库号', value: 'H55' },
        { source: 'confirm.tsv', field: '复核', value: '入库' },
      ],
    },
  })
  const events = [
    read('source.txt'),
    read('confirm.tsv'),
    verify('V9'),
    verify('V8'),
    { tool: 'write_document', args: { name: 'receipt.md', body: 'V8 H55' } },
    { text: '已交付。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '补件。' })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '只有同一编号和库号的复核为“入库”才生成 receipt.md。',
  }).taskId!
  const done = await a.result(taskId)
  assert.equal(done.steps[2]!.status, 'error')
  assert.deepEqual(done.prerequisite?.proof?.keys, ['V8', 'H55'], JSON.stringify(done.steps))
  assert.equal(done.outcome?.state, 'delivered')
})

test('when one identifying value is unlabelled, the other named key cannot conceal a wrong location', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'order.txt'), '领货点 青江 单号 C-304\n')
  writeFileSync(join(dir, 'wrong.txt'), '领货点 北门 单号 C-304 取件人 青江 点验 通过\n')
  writeFileSync(join(dir, 'other.tsv'), '领货点\t单号\t取件人\t点验\n北门\tC-304\t青江\t通过\n')
  writeFileSync(join(dir, 'long.txt'), '领货点 青江西 单号 C-304 点验 通过\n')
  writeFileSync(join(dir, 'prefix.txt'), '领货点 青江 单号 C-3040 旧号 C-304 点验 通过\n')
  writeFileSync(join(dir, 'correct.txt'), '领货点 青江 单号 C-304 点验 通过\n')
  const keys = ['领货点', '单号']
  const certify = (source: string) => ({
    tool: 'check_delivery',
    args: {
      source: 'order.txt',
      keys,
      value: '青江',
      additional: [
        { field: '单号', value: 'C-304' },
        { source, field: '点验', value: '通过', keys },
      ],
    },
  })
  const events = [
    read('order.txt'),
    read('wrong.txt'),
    read('other.tsv'),
    read('long.txt'),
    read('prefix.txt'),
    read('correct.txt'),
    certify('wrong.txt'),
    certify('other.tsv'),
    certify('long.txt'),
    certify('prefix.txt'),
    certify('correct.txt'),
    { tool: 'write_document', args: { name: 'gate.txt', body: '青江 C-304' } },
    { text: '已核对。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '停止。' })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '只有同一领货点和单号的点验为“通过”才能生成 gate.txt。',
  }).taskId!
  const end = await app.result(taskId)
  const checks = end.steps.filter((s) => s.name === 'check_delivery')
  assert.deepEqual(
    checks.map((s) => s.status),
    ['error', 'error', 'error', 'error', 'done'],
    JSON.stringify(checks),
  )
  const proof = end.prerequisite?.proof
  assert.deepEqual(proof?.keys, ['青江', 'C-304'])
  assert.deepEqual(
    proof?.facts?.map((f) => f.value),
    ['通过'],
  )
  assert.deepEqual(proof?.inputs.map((f) => f.name).sort(), ['correct.txt', 'order.txt'])
  assert.equal(end.outcome?.state, 'delivered')
  assert.equal(app.calls.length, events.length)
})

test('an identifier label is never a fallback value for a missing binding', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'pick.txt'), '库位 竹室 票号 DX34\n')
  writeFileSync(join(dir, 'mark.txt'), '库位 菊室 票号 DX34 收取 完成\n')
  const events = [
    read('pick.txt'),
    read('mark.txt'),
    {
      tool: 'check_delivery',
      args: { source: 'mark.txt', keys: ['库位', '票号'], field: '收取', value: '完成' },
    },
    {
      tool: 'check_delivery',
      args: {
        source: 'pick.txt',
        keys: ['库位', '票号'],
        field: '票号',
        value: 'DX34',
        additional: [{ source: 'mark.txt', field: '收取', value: '完成' }],
      },
    },
    write,
    { text: '需要重新核对库位。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '资料不足。' })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: '只有同一库位和票号的收取为“完成”才生成 gate.txt。',
  }).taskId!
  const result = await app.result(taskId)
  assert.deepEqual(
    result.steps.filter((s) => s.name === 'check_delivery').map((s) => s.status),
    ['error', 'error'],
  )
  assert.equal(result.prerequisite?.proof, undefined)
  assert.equal(result.outcome?.state, 'partial')
  assert.equal(app.work.item(taskId).artifacts.length, 0)
})

test('a verbatim line identifying the order is not another condition or a replacement for either named column', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'order.txt'), '当日原单\n件号 T94 批次 R2\n')
  writeFileSync(
    join(dir, 'release.tsv'),
    '件号\t批次\t点验\t复检\nT94\tR2\t通过\t通过\nT94\tR3\t通过\t通过\n',
  )
  const verify = (value: string) => ({
    tool: 'check_delivery',
    args: {
      source: 'release.tsv',
      keys: ['T94', 'R2'],
      field: '点验',
      value: '通过',
      additional: [
        { field: '复检', value: '通过' },
        { source: 'order.txt', value },
      ],
    },
  })
  const events = [
    read('order.txt'),
    read('release.tsv'),
    verify('件号 T94 批次 R3'),
    verify('件号 T94 批次 R2'),
    { tool: 'write_document', args: { name: 'check.md', body: 'T94 R2' } },
    { text: '已交付。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '缺件。' })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '先读 order.txt 和 release.tsv。只有同一件号和批次的“点验”和“复检”都为“通过”才生成 check.md。',
  }).taskId!
  const done = await a.result(taskId)
  assert.equal(done.steps[2]!.status, 'error')
  assert.equal(done.outcome?.state, 'delivered', JSON.stringify(done.steps))
  assert.deepEqual(
    done.prerequisite?.proof?.facts?.map((f) => f.field),
    ['点验', '复检'],
  )
  assert.equal(done.prerequisite?.proof?.inputs.length, 2)
})

test('a receipt includes both actual named columns even when a single value was supplied', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'checks.tsv'), '编号\t接收\t复核\nH43\t确认\t确认\n')
  const a = await agent(
    t,
    (_, i) =>
      [
        read('checks.tsv'),
        { tool: 'check_delivery', args: { source: 'checks.tsv', keys: ['H43'], value: '确认' } },
        { tool: 'write_document', args: { name: 'ship.md', body: 'H43' } },
        { text: '已写出。' },
      ][i] ?? { text: '完毕。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '只有 checks.tsv 中 H43 的“接收”和“复核”均为“确认”才生成 ship.md。',
  }).taskId!
  const t2 = await a.result(taskId)
  const proof = t2.prerequisite?.proof
  assert.equal(t2.outcome?.state, 'delivered', JSON.stringify(t2.steps))
  assert.deepEqual(
    proof?.facts?.map((f) => [f.field, f.value]),
    [
      ['接收', '确认'],
      ['复核', '确认'],
    ],
  )
  const ref = a.work.item(taskId).resources.find((r) => r.id === proof?.source)
  assert.equal(ref?.name, 'checks.tsv')
  assert.equal(ref?.hash, proof?.inputs[0]?.hash)
})

for (const mode of ['add', 'replace', 'keep'] as const)
  test(
    'a user can add a constraint to a selected method or explicitly replace it · ' + mode,
    async (t) => {
      const dir = temp(t)
      writeFileSync(join(dir, 'picks.txt'), identifiers)
      writeFileSync(join(dir, 'packing.txt'), 'RN5 MT-552 包装 完好\n')
      const packing = {
        tool: 'check_delivery',
        args: { source: 'packing.txt', keys: proof.args.keys, field: '包装', value: '完好' },
      }
      const both = {
        tool: 'check_delivery',
        args: { ...packing.args, additional: [{ source: proof.args.source, value: proof.args.value }] },
      }
      const events = [
        read('picks.txt'),
        read('packing.txt'),
        packing,
        write,
        { text: '本轮到此。' },
        read('late.txt'),
        both,
        write,
        { text: '两项已核对。' },
      ]
      const a = await agent(t, (_, i) => events[i] ?? { text: '结束。' })
      const policy = '只有同一箱号和托单的签收结论为“已核准”，才能生成文件。'
      const methodId = a.send({
        kind: 'method.save',
        agentId: 'default',
        revision: 0,
        enabled: true,
        name: '签收后放行',
        description: '使用原单和签收凭据',
        instructions: policy,
      }).entityId!
      const verb =
        mode === 'add'
          ? '在原方法上再加一个条件'
          : mode === 'keep'
            ? '不要取消原来的条件，再加一项'
            : '取消原来的条件，这次改为'
      const taskId = a.send({
        kind: 'task.start',
        agentId: 'default',
        methodId,
        methodRevision: 1,
        roots: [connectRoot(a.db, dir).id],
        text:
          verb +
          '。核对 picks.txt 与 packing.txt，只有同一箱号和托单的包装为“完好”，才能生成 gate.txt。',
      }).taskId!
      const first = await a.result(taskId)
      if (mode === 'replace') {
        assert.equal(first.outcome?.state, 'delivered', JSON.stringify(first.steps))
        assert.doesNotMatch(first.prerequisite!.request, /已核准/)
        assert.deepEqual(
          first.prerequisite!.proof!.facts?.map((f) => f.value),
          ['完好'],
        )
        return
      }
      assert.equal(first.outcome?.state, 'partial', JSON.stringify(first.steps))
      assert.match(first.prerequisite!.request, /已核准/)
      assert.equal(first.prerequisite!.proof, undefined)
      assert.equal(a.work.item(taskId).artifacts.length, 0)
      await a.restart()
      writeFileSync(join(dir, 'late.txt'), approvals)
      a.send({ kind: 'task.send', taskId, text: '新回执已补齐，接着办。' })
      const end = await a.result(taskId)
      assert.equal(end.outcome?.state, 'delivered', JSON.stringify(end.steps))
      assert.deepEqual(end.prerequisite!.proof!.facts?.map((f) => f.value).sort(), ['完好', '已核准'])
      assert.equal(a.work.item(taskId).artifacts.length, 1)
    },
  )

test('a continuation in a later clause keeps every outstanding check across separate submissions and restarts', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'picks.txt'), identifiers)
  writeFileSync(join(dir, 'check.tsv'), '箱号\t托单\t点验\nRN5\tMT-552\t待查\n')
  writeFileSync(join(dir, 'scan.txt'), bad)
  const input =
    '查 picks.txt、check.tsv、scan.txt，只有同一箱号和托单的点验为“良好”且签收为“已核准”才能生成 gate.txt。'
  const events = [
    read('picks.txt'),
    read('check.tsv'),
    read('scan.txt'),
    { text: '还需要点验和签收。' },
    read('check.tsv'),
    { text: '还缺签收核准。' },
    read('scan.txt'),
    {
      tool: 'check_delivery',
      args: {
        ...proof.args,
        source: 'scan.txt',
        additional: [{ source: 'check.tsv', field: '点验', value: '良好' }],
      },
    },
    write,
    { text: '已出件。' },
  ]
  const app = await agent(t, (_, i) => events[i] ?? { text: '没有其他工作。' })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, dir).id],
    text: input,
  }).taskId!
  const first = await app.result(taskId)
  assert.equal(first.outcome?.state, 'partial')
  await app.restart()
  writeFileSync(join(dir, 'check.tsv'), '箱号\t托单\t点验\nRN5\tMT-552\t良好\n')
  app.send({ kind: 'task.send', taskId, text: '那边先改好一张了。麻烦接着核实一下。' })
  const second = await app.result(taskId)
  assert.equal(second.continueFrom, first.id)
  assert.equal(second.prerequisite?.request, input)
  assert.equal(second.outcome?.state, 'partial')
  assert.equal(app.work.item(taskId).artifacts.length, 0)
  assert.ok(app.calls.every((c) => !c.tools?.some((t) => t.function.name === 'write_document')))
  await app.restart()
  writeFileSync(join(dir, 'scan.txt'), approvals)
  app.send({ kind: 'task.send', taskId, text: '另一张也齐了，继续。' })
  const end = await app.result(taskId)
  assert.equal(end.continueFrom, second.id)
  assert.equal(end.outcome?.state, 'delivered', JSON.stringify(end.steps))
  assert.deepEqual(end.prerequisite?.proof?.facts?.map((f) => f.value).sort(), ['已核准', '良好'])
  assert.deepEqual(end.prerequisite?.proof?.inputs.map((r) => r.name).sort(), [
    'check.tsv',
    'picks.txt',
    'scan.txt',
  ])
  assert.equal(app.work.item(taskId).artifacts[0]?.editions.length, 1)
  assert.equal(app.calls.length, events.length)
})
test('a different question and a request to wait do not pick up an unfinished delivery', async (t) => {
  const app = await agent(t, () => ({ text: '收到。' }))
  for (const text of [
    '改个话题，补充一个新问题。今天周几？',
    '新材料到了，先不要继续，等我确认。',
    '帮我解释“继续”这个词的含义。',
  ]) {
    const taskId = app.send({ kind: 'task.start', agentId: 'default', text: request }).taskId!
    const prior = await app.result(taskId)
    assert.equal(prior.outcome?.state, 'partial')
    app.send({ kind: 'task.send', taskId, text })
    const other = await app.result(taskId)
    assert.equal(other.continueFrom, undefined, text)
    assert.equal(other.prerequisite, undefined, text)
    assert.ok(!other.expected?.length, text)
  }
})

test('explicit key columns on separate records cannot fall back to a matching word in notes', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'lot.txt'), '车位 青叶 通行号 X6 凭证号 B4\n')
  writeFileSync(join(dir, 'a.tsv'), '车位\t通行号\t检查\t备注\n北树\tX6\t通过\t青叶\n')
  writeFileSync(join(dir, 'b.txt'), '车位 北树 通行号 X6 检查 通过 备注 青叶\n')
  writeFileSync(join(dir, 'c.tsv'), '车位\t通行号\t检查\t备注\n青叶\tX6\t通过\t北树\n')
  const pass = (source: string) => ({
    tool: 'check_delivery',
    args: { source, keys: ['X6', '青叶'], field: '检查', value: '通过' },
  })
  const events = [
    read('lot.txt'),
    read('a.tsv'),
    read('b.txt'),
    read('c.tsv'),
    pass('a.tsv'),
    pass('b.txt'),
    pass('c.tsv'),
    { tool: 'write_document', args: { name: 'note.txt', body: '青叶 X6' } },
    { text: '已出件。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '完毕。' })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '根据 lot.txt，只有同一车位和通行号的检查为“通过”才能生成 note.txt。',
  }).taskId!
  const result = await a.result(taskId)
  assert.deepEqual(
    result.steps.filter((s) => s.name === 'check_delivery').map((s) => s.status),
    ['error', 'error', 'done'],
  )
  assert.equal(result.outcome?.state, 'delivered')
  assert.deepEqual(result.prerequisite?.proof?.inputs.map((r) => r.name).sort(), ['c.tsv', 'lot.txt'])
})

test('redundant identity details are checked but cannot replace a condition or reduce a composite key', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'request.txt'), '行李 A73 牌号 EP-15 取件窗口 榆树北窗\n')
  writeFileSync(join(dir, 'bad.tsv'), '行李\t牌号\t核对\nA73\tEP-16\t允许\n')
  writeFileSync(join(dir, 'good.tsv'), '行李\t牌号\t核对\nA73\tEP-15\t允许\n')
  const original = { source: 'request.txt', keys: ['A73', 'EP-15'], value: 'A73' }
  const pass = (source: string, field?: string) => ({
    tool: 'check_delivery',
    args: {
      source,
      keys: original.keys,
      field: '核对',
      value: '允许',
      additional: [
        { source: original.source, field, value: original.value },
        { source: original.source, value: 'EP-15' },
        { source: original.source, value: '榆树北窗' },
      ],
    },
  })
  const events = [
    read('request.txt'),
    read('bad.tsv'),
    read('good.tsv'),
    { tool: 'check_delivery', args: original },
    pass('bad.tsv', '行李'),
    pass('good.tsv', '牌号'),
    pass('good.tsv'),
    { tool: 'write_document', args: { name: 'note.txt', body: 'A73 EP-15 榆树北窗' } },
    { text: '可取。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '缺件。' })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '只有同一行李和牌号的核对为“允许”才能生成 note.txt，写行李、牌号和取件窗口。',
  }).taskId!
  const result = await a.result(taskId)
  const attempts = result.steps.filter((s) => s.name === 'check_delivery')
  assert.deepEqual(
    attempts.map((s) => s.status),
    ['error', 'error', 'error', 'done'],
    JSON.stringify(attempts),
  )
  assert.deepEqual(
    result.prerequisite?.proof?.facts?.map((f) => f.value),
    ['允许', '榆树北窗'],
  )
  assert.equal(result.outcome?.state, 'delivered')
})

test('the receipt uses the cited original, even when another file with matching keys was read first', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'order.txt'), '仓位 C3 券号 B8 领取柜 三楼北\n')
  writeFileSync(join(dir, 'old.txt'), '仓位 C3 券号 B8 复查 待核\n')
  writeFileSync(join(dir, 'final.txt'), '仓位 C3 券号 B8 复查 同意\n')
  for (const explicit of [false, true]) {
    const events = [
      read('old.txt'),
      read('order.txt'),
      read('final.txt'),
      {
        tool: 'check_delivery',
        args: {
          source: 'final.txt',
          keys: ['C3', 'B8'],
          field: '复查',
          value: '同意',
          additional: explicit ? [{ source: 'order.txt', value: '三楼北' }] : undefined,
        },
      },
      { tool: 'write_document', args: { name: 'out.txt', body: 'C3 B8 三楼北' } },
      { text: '已交付。' },
    ]
    const a = await agent(t, (_, i) => events[i] ?? { text: '结束。' })
    const text =
      (explicit
        ? '先看 old.txt，核实 order.txt 和 final.txt。'
        : '根据 order.txt，比对 old.txt 和 final.txt。') +
      '只有同一仓位和券号的复查为“同意”才能生成 out.txt，写仓位、券号和领取柜。'
    const taskId = a.send({
      kind: 'task.start',
      agentId: 'default',
      roots: [connectRoot(a.db, dir).id],
      text,
    }).taskId!
    const result = await a.result(taskId)
    assert.equal(result.outcome?.state, 'delivered')
    assert.deepEqual(result.prerequisite?.proof?.inputs.map((r) => r.name).sort(), [
      'final.txt',
      'order.txt',
    ])
  }
})

for (const style of ['full', 'display'] as const)
  test(
    'a copied material caption must agree with the exact open file and its version · ' + style,
    async (t) => {
      const dir = temp(t)
      const receipt = '柜台 D47 凭单 Y-57 点验 有效\n'
      const order = '柜台 D47 凭单 Y-57 取件处 门厅背面\n'
      writeFileSync(join(dir, 'record.txt'), receipt)
      writeFileSync(join(dir, 'job.txt'), order)
      const events: ({ tool: string; args: unknown } | { text: string })[] = []
      const a = await agent(t, (_, i) => events[i] ?? { text: '停。' })
      const rootId = connectRoot(a.db, dir).id
      const suffix = (name: string, text: string) => {
        const ref = describeResource(name, Buffer.from(text), { rootId, path: name })
        return style === 'full' ? ref.id : ref.hash.slice(0, 10)
      }
      const caption = (name: string, text: string) => name + ' · ' + suffix(name, text)
      const verify = (source: string) => ({
        tool: 'check_delivery',
        args: {
          source,
          field: '点验',
          value: '有效',
          keys: ['柜台 D47', '凭单 Y-57'],
          additional: [
            { source: caption('job.txt', order), value: 'D47' },
            { source: caption('job.txt', order), value: 'Y-57' },
            { source: caption('job.txt', order), field: '取件处', value: '门厅背面' },
          ],
        },
      })
      events.push(
        read('job.txt'),
        read('record.txt'),
        verify('job.txt · ' + suffix('record.txt', receipt)),
        verify(caption('record.txt', receipt + '旧版')),
        verify(caption('record.txt', receipt)),
        { tool: 'write_document', args: { name: 'claim.txt', body: 'D47 Y-57 门厅背面' } },
        { text: '已出件。' },
      )
      const taskId = a.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [rootId],
        text: '核对 job.txt 和 record.txt，仅在同一柜台和同一凭单的点验为“有效”时，才能写 claim.txt，写柜台、凭单和取件处。',
      }).taskId!
      const result = await a.result(taskId)
      const checks = result.steps.filter((s) => s.name === 'check_delivery')
      assert.deepEqual(
        checks.map((s) => s.status),
        ['error', 'error', 'done'],
        JSON.stringify(checks),
      )
      assert.deepEqual(
        result.prerequisite?.proof?.facts?.map((f) => f.value),
        ['有效', '门厅背面'],
      )
      assert.deepEqual(result.prerequisite?.proof?.inputs.map((r) => r.name).sort(), [
        'job.txt',
        'record.txt',
      ])
      assert.equal(result.outcome?.state, 'delivered')
    },
  )

test('a reference to an answer is not a file and the error identifies which extra source to fix', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'picks.txt'), identifiers)
  writeFileSync(join(dir, 'late.txt'), approvals)
  const events = [
    read('picks.txt'),
    read('late.txt'),
    { ...proof, args: { ...proof.args, source: 'not-read.txt' } },
    {
      ...proof,
      args: {
        ...proof.args,
        additional: [
          { source: 'picks.txt', value: '东门' },
          { source: '用户答复 第 1 轮', field: '到场时间', value: '09:35' },
        ],
      },
    },
    proof,
    write,
    { text: '已交付。' },
  ]
  const a = await agent(t, (_, i) => events[i] ?? { text: '结束。' })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: request,
  }).taskId!
  const result = await a.result(taskId)
  const checks = result.steps.filter((s) => s.name === 'check_delivery')
  assert.deepEqual(
    checks.map((s) => s.status),
    ['error', 'error', 'done'],
  )
  assert.match(checks[0]!.summary, /source .*已读原件/)
  assert.match(checks[1]!.summary, /additional\[1\]\.source .*用户答复/)
  assert.ok(!a.calls[4]!.tools?.some((t) => t.function.name === 'write_document'))
  assert.equal(result.outcome?.state, 'delivered')
})
