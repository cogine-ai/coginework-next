import { aggregateGap, jsonReceipt, jsonStructure } from '../src/host/runtime/json-receipt.ts'
import { listDifference } from '../src/host/runtime/computations.ts'
import { decodeLists } from '../src/host/runtime/ollama.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compute, badEquation, readNumber } from '../src/host/runtime/arithmetic.ts'
import { agent } from './fixtures/agent.ts'
import { attach, connectRoot } from '../src/host/files/resources.ts'
import { temp, until } from './helpers.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { prepareReview } from '../src/host/runtime/review.ts'

test('decimal arithmetic, elapsed hours, constraints and explicit rounding', () => {
  for (const [expression, value] of [
    ['.1+0.2', '0.3'],
    ['80*12.5%', '10'],
    ['(17:45 - 15:15)/60×56+9.5', '149.5'],
    ['hours(11:35, 14:05)*132 <= 330', 'true'],
    ['hours(09:30,10:00)*23>12', 'false'],
    ['round(2/3,2)', '0.67'],
    ['-3+3*(2+4)', '15'],
    ['ceil(101/25)', '5'],
    ['sum(1, 2, -0.2)', '2.8'],
    ['18>=10 and (2.75*18+9)<=60', 'true'],
    ['18>=20 and (2.75*18+9)<=60', 'false'],
    ['18>=20 or 9<3 and 5=5', 'false'],
    ['1>0 or 1>2 and 3>4', 'true'],
    ['1 > 2 || 3==3 && 8%<0.09', 'true'],
  ] as const)
    assert.equal(compute(expression), value)
  for (const expression of [
    '1/0',
    'mystery()',
    '2+',
    '30:67',
    'hours(17:00,06:00)',
    '5 6',
    '3.2.8',
    '1;2',
    '0.2e10000',
    '('.repeat(90) + '1' + ')'.repeat(90),
    '√-1',
    '1.3 > 2 = 0',
    '0>1 and 2/0<3',
    '10>9 or hours(24:00,14:00)>10',
    '9 > 2 and 3',
    '9 and 1 > 0',
    '22 >= 2 > 1',
  ])
    assert.throws(() => compute(expression))
  assert.equal(badEquation('应交 52 × 2 + 4 = 106 元')?.expected, '108')
  assert.equal(badEquation('34.50 x 2 = 69.0，没问题。'), undefined)
  for (const text of [
    '货号 KM-2=17',
    '1+1≈2',
    '日期 2026-12-29',
    'a=3',
    '将 8:00 调整到 9:00',
    '1/3=0.33',
    'x1+2=3',
    'a+1+2=12',
    '>= 30',
  ])
    assert.equal(badEquation(text), undefined, text)
})
test('intermediate sums on the right of an equality are compared as a whole', () => {
  for (const text of [
    '整箱 15×1.6 + 2×3 = 24 + 6 | **30**',
    '3 * 16 = 50 - 2 = 48',
    '8+4 = 2 × (4 + 2) 米',
    '8+4 = 2 + 调整值',
    '7+9 = 6 + 10.',
    '2*4=9−1',
  ])
    assert.equal(badEquation(text), undefined, text)
  assert.equal(badEquation('3 × 8 = 10 + 13 = 23')?.expected, '24')
  assert.equal(badEquation('3 × 8 = 10 + 14 = 25')?.claim, '10 + 14 = 25')
})

test('cross-checking a numeric field binds to the exact field or unique text, never to a neighboring row', () => {
  const body = JSON.stringify({ keys: [{ cost: 52 }, { cost: 53 }], total: 105 })
  assert.equal(readNumber(body, '/keys/1/cost'), '53')
  assert.equal(readNumber('余量为 23.50 米，原料为 50 米。', '余量为 {value} 米'), '23.5')
  for (const ptr of ['/keys/2/cost', 'not-a-target', '/keys/map', '/total/0'])
    assert.throws(() => readNumber(body, ptr))
  assert.throws(() => readNumber('乙 77 米；乙 23 米', '乙 {value} 米'))
})
test('an incorrect intermediate value cannot pass via a correct total or a model verdict', async (t) => {
  const items = [
    {
      label: '第二项开始',
      expression: '26+39',
      quotes: ['校色 26 秒', '预热 39 秒'],
      file: 'timers.json',
      at: '/stages/1/begin',
    },
  ]
  const app = await agent(
    t,
    (_, i) =>
      [
        { tool: 'calculate', args: { items } },
        {
          tool: 'write_document',
          args: { name: 'timers.json', body: '{"stages":[{"begin":0},{"begin":64}],"total":102}' },
        },
        { text: '总共 102 秒。' },
        { text: '总共 102 秒。' },
      ][i] ?? { text: '总共 102 秒。' },
  )
  const file = attach(app.db, 'list.txt', Buffer.from('校色 26 秒，预热 39 秒，然后持续 37 秒。'))
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '算出每项时刻，生成 timers.json。',
    files: [file.id],
    review: true,
  }).taskId!
  const result = await app.result(taskId)
  assert.equal(result.calculations?.[0]?.value, '65', JSON.stringify(result.steps))
  assert.equal(result.calculations?.[0]?.sources?.[0]?.resourceId, file.id)
  assert.equal(result.review?.status, 'contradiction', JSON.stringify(result.review))
  assert.match(result.review!.reason!, /65/)
  assert.equal(result.status, 'failed')
  assert.match(result.calculationGap!, /65/)
})
test('an ungrounded quotation cannot be presented as an extracted number, and correction rereads the newly saved edition', async (t) => {
  let taskId = ''
  const items = [
    {
      label: '耗材',
      expression: '23*5+9',
      unit: '米',
      file: 'material.txt',
      at: '用量 {value} 米',
      quotes: ['卷材 23 米'],
    },
  ]
  const app = await agent(
    t,
    (_, i) =>
      [
        { tool: 'calculate', args: { items: [{ ...items[0], quotes: ['卷材 24 米'] }] } },
        { tool: 'calculate', args: { items } },
        { tool: 'write_document', args: { name: 'material.txt', body: '用量 115 米' } },
        { text: '初稿完成' },
        { tool: 'read_material', args: { source: 'material.txt' } },
        {
          tool: 'edit_document',
          args: {
            artifactId: taskId ? app.work.item(taskId).artifacts[0]?.id : '',
            version: 1,
            edits: [{ before: '115', after: '124' }],
          },
        },
        { text: '已校正' },
      ][i] ?? { text: '结束' },
  )
  const file = attach(app.db, 'catalog.txt', Buffer.from('卷材 23 米，共 5 卷，另 9 米。'))
  taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请计算用量，输出 material.txt。',
    files: [file.id],
  }).taskId!
  const done = await app.result(taskId)
  assert.equal(done.steps[0]?.status, 'error')
  assert.equal(done.reply, '已校正', JSON.stringify(done.steps))
  assert.equal(done.calculationGap, undefined)
  assert.equal(done.calculations?.length, 1)
  const packet = await prepareReview(app.db, done, done.reply, 32000)
  assert.ok('input' in packet)
  assert.match(packet.input, /124/)
  assert.match(packet.input, /23\*5\+9/)
})

test('quotation and code do not create obligations, fullwidth arithmetic is still checked', () => {
  for (const example of [
    '出错示例 “4+4=7” 正确是 4+4=8',
    '`4+4=7`',
    '> 4+4=7\n4+4=8',
    '```text\n4+4=7\n```',
    '原文 4+4=7',
    'https://example.org/search?4+4=7',
    ' '.repeat(60000) + '4=4',
    'USD 1,200+5=1205',
  ])
    assert.equal(badEquation(example), undefined, example.slice(0, 80))
  assert.equal(badEquation('合计 ５３ｘ２＝１００。')?.expected, '106')
  assert.equal(badEquation('合计 60 × 4 = **140 元**')?.expected, '240')
  assert.equal(badEquation('Use 4 + 8 = 14.')?.expected, '12')
  assert.equal(compute('(2+3) X .2'), '1')
  assert.equal(readNumber('{"total":12.12345678912345678}', '/total'), '12.12345678912345678')
  for (const amount of ['10e-1', '1,000', '7.2.3'])
    assert.throws(() => readNumber('余量 ' + amount, '余量 {value}'))
})

test('only the local calculator may recover the missing closing bracket after complete objects', () => {
  const schema = { properties: { items: { type: 'array' }, body: { type: 'string' } } }
  const result = [{ label: '票款', expression: '2*9', quotes: ['原价九元'] }]
  const missing = JSON.stringify(result).slice(0, -1)
  const args = { items: missing, body: missing }
  decodeLists(args, schema, 'calculate')
  assert.deepEqual(args.items, result)
  assert.equal(args.body, missing)
  for (const [tool, items] of [
    ['write_document', missing],
    ['mcp_call', missing],
    ['calculate', missing + ','],
    ['calculate', missing.slice(0, -1)],
    ['calculate', missing + '{}'],
  ]) {
    const input = { items }
    decodeLists(input, schema, tool)
    assert.equal(input.items, items)
  }
  const complete = { items: JSON.stringify(result) }
  decodeLists(complete, schema, 'other')
  assert.deepEqual(complete.items, result)
})

test('a stale price and a selected caption do not count as current source quotes', async (t) => {
  const root = temp(t)
  const path = join(root, 'stock.txt')
  writeFileSync(path, '器材 39 元。标签 7 元。')
  const read = { tool: 'read_material', args: { source: 'stock.txt' } }
  const cite = (quote: string) => ({
    tool: 'calculate',
    args: { items: [{ label: '现价', expression: '56+7', quotes: [quote] }] },
  })
  const app = await agent(
    t,
    (_, i) =>
      [
        read,
        {
          tool: 'ask_user',
          args: {
            question: '请选择类型。',
            fields: [{ prompt: '类型', choices: ['器材 39 元', '其他'] }],
          },
        },
        read,
        cite('器材 39 元'),
        cite('标签 7 元'),
        { text: '按现价共 63 元。' },
      ][i] ?? { text: '结束' },
  )
  const { taskId, turnId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '按最新的 stock.txt 计算总价。',
    roots: [connectRoot(app.db, root).id],
  })
  const q = await until(() => app.work.item(taskId!).turns[0]?.requests[0])
  writeFileSync(path, '器材 56 元。标签 7 元。')
  app.send({
    kind: 'request.respond',
    taskId: taskId!,
    turnId: turnId!,
    requestId: q.id,
    revision: q.revision,
    answer: [['器材 39 元']],
  })
  const turn = await app.result(taskId!)
  assert.equal(turn.steps[3]?.status, 'error')
  assert.match(turn.steps[3]!.summary, /找不到连续原文/)
  assert.equal(turn.calculations?.[0]?.sources?.[0]?.resourceId, turn.steps[2]?.reading?.resource.id)
  assert.notEqual(turn.steps[0]?.reading?.resource.id, turn.steps[2]?.reading?.resource.id)
})

test('directional list checks preserve quantities and identifiers and stay on demand', async (t) => {
  const expected = ['003', 'AB', 'AB', 'b', 'k', 'K']
  const actual = ['003', 'AB', 'b', 'B', 'K', 'K']
  assert.deepEqual(listDifference(expected, actual), { missing: ['AB', 'k'], extra: ['B', 'K'] })
  assert.deepEqual(listDifference(['003'], ['3']), { missing: ['003'], extra: ['3'] })
  assert.deepEqual(listDifference([], ['Aa', 'Aa']), { missing: [], extra: ['Aa', 'Aa'] })
  const app = await agent(
    t,
    (_, i) =>
      [
        { tool: 'more_tools', args: { group: 'calculate' } },
        { tool: 'compare_lists', args: { expected, actual } },
        { text: '核对完成。' },
      ][i] ?? { text: '结束' },
  )
  const turn = await app.result(
    app.send({ kind: 'task.start', agentId: 'default', text: '核对两张手写清单。' }).taskId!,
  )
  const seen = (i: number) => app.calls[i]?.tools?.some((t) => t.function.name === 'compare_lists')
  assert.ok(!seen(0) && seen(1))
  assert.match(turn.steps[1]!.summary, /实际缺少.*"AB","k"/)
  assert.match(turn.steps[1]!.summary, /实际多出.*"B","K"/)
})

test('misplaced values do not create a phantom file requirement and a unique suffix preserves the full number', async (t) => {
  assert.equal(readNumber('运价 12.75 元/天，按天计算', '{value} 元/天'), '12.75')
  for (const text of ['运价 7 元/天，另 6 元/天', '运价 1,200 元/天', '运价 1e-2 元/天'])
    assert.throws(() => readNumber(text, '{value} 元/天'))
  const app = await agent(t, (_, i) => {
    const entry = { label: '小计', expression: '11*5', file: '应付.txt' }
    if (!i) return { tool: 'calculate', args: { items: [{ ...entry, at: '{"total":55}' }] } }
    if (i === 1) return { tool: 'calculate', args: { items: [{ ...entry, at: '合计 {value} 元' }] } }
    if (i === 2) return { tool: 'write_document', args: { name: entry.file, body: '合计 55 元' } }
    return { text: '已经保存' }
  })
  const turn = await app.result(
    app.send({ kind: 'task.start', agentId: 'default', text: '请计算并交付 应付.txt。' }).taskId!,
  )
  assert.equal(turn.steps[0]?.status, 'error')
  assert.match(turn.steps[0]!.summary, /JSON 指针/)
  assert.equal(turn.calculations?.length, 1)
  assert.equal(turn.calculationGap, undefined)
  assert.equal(turn.outcome?.state, 'delivered')
})

for (const exists of [true, false])
  test(
    'a repaired field may replace only an unresolved locator, readable earlier value: ' + exists,
    async (t) => {
      const bind = (at: string) => ({
        tool: 'calculate',
        args: { items: [{ label: '根数', expression: '18*4', file: 'cut.json', at }] },
      })
      const app = await agent(
        t,
        (_, i) =>
          [
            bind('/declared'),
            {
              tool: 'write_document',
              args: {
                name: 'cut.json',
                body: exists ? '{"declared":70,"actual":72}' : '{"actual":72}',
              },
            },
            { text: '结果已写入' },
            bind('/actual'),
            { text: '结果已核实' },
          ][i] ?? { text: '完成' },
      )
      const turn = await app.result(
        app.send({ kind: 'task.start', agentId: 'default', text: '计算根数，写入 cut.json。' }).taskId!,
      )
      if (exists) {
        assert.match(turn.calculationGap!, /70/)
        assert.equal(turn.calculations?.length, 2)
      } else {
        assert.deepEqual(
          turn.calculations?.map((c) => c.at),
          ['/actual'],
        )
        assert.equal(turn.calculationGap, undefined)
      }
    },
  )

test('JSON receipts report the saved root and individual checks without treating a detail as a summary', () => {
  const body = '{"zones":[{"draw":4}],"rating":"4","enabled":false,"limit":null}'
  const file = { name: 'current.json', id: 'ref' }
  const row = { label: '值', expression: '2+2', value: '4', file: file.name, at: '/draw' }
  assert.deepEqual(jsonStructure(body), {
    root: 'object',
    fields: [
      ['zones', 'array'],
      ['rating', 'string'],
      ['enabled', 'boolean'],
      ['limit', 'null'],
    ],
    clipped: false,
  })
  assert.deepEqual(jsonStructure('[1,2]'), { root: 'array' })
  const report = jsonReceipt(
    body,
    {
      calculations: [
        row,
        { ...row, file: file.id, at: '/zones/0/draw' },
        { ...row, expression: '2+3', at: '/rating' },
        { ...row, file: 'unrelated.json', at: '/other' },
      ],
    },
    file,
  )
  assert.match(report, /"boundBelowRoot":\["draw"\]/)
  assert.equal(jsonStructure('{"draw":4}', ['/zones/0/draw']).boundBelowRoot, undefined)
  assert.deepEqual(
    jsonStructure('{}', ['/nested/v~1s', '/nested/v~1s', '/a~0b', '/v']).boundBelowRoot,
    ['v/s'],
  )
  assert.match(report, /"\/zones\/0\/draw","4","一致"/)
  assert.match(report, /"\/draw","未读到/)
  assert.match(report, /"\/rating","4","应为 5"/)
  assert.doesNotMatch(report, /\/other/)
  const fields = Object.fromEntries(Array.from({ length: 90 }, (_, i) => ['v' + i, i]))
  const summary = jsonStructure(JSON.stringify(fields))
  assert.equal(summary.clipped, true)
  assert.equal(summary.fields?.length, 24)
})

test('writer and independent review see the same top-level structure and current bound value', async (t) => {
  const file = 'units.json'
  const app = await agent(
    t,
    (_, i) =>
      [
        {
          tool: 'calculate',
          args: { items: [{ label: '全部', expression: '3*7', file, at: '/amount' }] },
        },
        { tool: 'write_document', args: { name: file, body: '{"amount":21,"counts":[7,7,7]}' } },
      ][i] ?? { text: '合计 21。' },
  )
  const note = attach(app.db, 'units.txt', Buffer.from('3 盒，每盒 7 张。'))
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '按资料算出整批张数，生成 units.json，amount 是合计值。',
    files: [note.id],
  }).taskId!
  const done = await app.result(id)
  assert.equal(done.status, 'done')
  const receipt = app.calls[2]?.messages.findLast((m) => m.role === 'tool')?.content ?? ''
  assert.match(receipt, /"amount","number"/)
  assert.match(receipt, /"\/amount","21","一致"/)
  const packet = await prepareReview(app.db, done, done.reply, 32000)
  assert.ok('input' in packet)
  assert.match(
    packet.input,
    /"structure":\{"root":"object","fields":\[\["amount","number"\],\["counts","array"\]\]/,
  )
  assert.match(packet.input, /仅明细/)
})

test('an aggregate with numeric, locatable keys needs one complete set, not an arbitrary line or a caption', () => {
  const name = 'ticket.json'
  const request =
    '核算整单汇总，生成 ticket.json。fare 是票价，fee 是手续费。两项均为数字，逐项复算并定位。'
  const rows = {
    trips: [
      { fare: 3, fee: 0.4 },
      { fare: 8, fee: 0.2 },
    ],
  }
  const paths = ['/trips/0/fare', '/trips/0/fee', '/trips/1/fare', '/trips/1/fee']
  const issue = (v: unknown, ptrs: string[], text = request) =>
    aggregateGap(text, name, JSON.stringify(v), ptrs)
  assert.match(issue(rows, paths)!, /唯一.*fare、fee/)
  assert.match(issue({ fare: 11, fee: 0.6 }, ['/fare'])!, /整体数值/)
  assert.match(issue({ fare: '11', fee: 0.6 }, ['/fare', '/fee'])!, /数字/)
  assert.equal(issue({ ...rows, fare: 11, fee: 0.6 }, [...paths, '/fare', '/fee']), undefined)
  assert.equal(issue({ bill: { fare: 11, fee: 0.6 } }, ['/bill/fare', '/bill/fee']), undefined)
  assert.equal(issue(rows, paths, request.replace('整单汇总', '每条线路合计')), undefined)
  assert.equal(issue(rows, paths, '请将两种票价的变化列入数组。'), undefined)
  assert.equal(issue(rows, paths, request.replace('ticket.json', 'summary.json')), undefined)
  assert.equal(issue(rows, paths, request.replace('逐项复算并定位', '给出结论')), undefined)
  assert.equal(issue(rows, paths, request.replace('均为数字', '可以写成文本')), undefined)
  assert.equal(
    issue(rows, paths, '核算整单汇总，生成 ticket.json。逐项复算，参考材料中的对应字段。'),
    undefined,
  )
})

test('a missing whole-document check is raised before accepting an independent model verdict', async (t) => {
  const file = 'units.json'
  const parts = [
    { label: '箱一', expression: '2*4' },
    { label: '箱二', expression: '3*4' },
  ]
  const items = parts.flatMap((part, i) => [
    { ...part, file, at: '/lots/' + i + '/count' },
    { ...part, expression: part.expression + '*5', file, at: '/lots/' + i + '/price' },
  ])
  const app = await agent(
    t,
    (_, i) =>
      [
        { tool: 'calculate', args: { items } },
        {
          tool: 'write_document',
          args: { name: file, body: '{"lots":[{"count":8,"price":40},{"count":12,"price":60}]}' },
        },
      ][i] ?? { text: '两个箱的数据分别列出。' },
  )
  const source = attach(app.db, 'goods.txt', Buffer.from('两箱分别有两包和三包，每包四支，每支五元。'))
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '核算汇总，交付 units.json。count 是支数，price 是费用。都是数字。逐项复算并定位到字段。',
    files: [source.id],
    review: true,
  }).taskId!
  const row = await app.result(id)
  assert.match(row.calculationGap!, /count、price/)
  assert.equal(row.review?.status, 'inconclusive')
  assert.equal(row.status, 'failed')
  assert.ok(!app.calls.some((c) => JSON.stringify(c.messages).includes('你是独立复核人')))
})

const twoLists = {
  tool: 'compare_lists',
  args: { expected: ['DX-09', 'DX-13', 'DX-07'], actual: ['DX-13', 'DX-18', 'DX-07'] },
}
const verbose = '共同项 DX-13、DX-07。缺少 DX-09，多出 DX-18。'
const concise = '缺少 DX-09，多出 DX-18。'

test('an identifiers-only request gets one compact writing pass without repeating work or carrying matched IDs', async (t) => {
  const app = await agent(
    t,
    (_, i) =>
      [{ tool: 'more_tools', args: { group: 'calculate' } }, twoLists, { text: verbose }][i] ?? {
        text: concise,
      },
  )
  const turn = await app.result(
    app.send({
      kind: 'task.start',
      agentId: 'default',
      text: '请核对两份发运清单。只告诉我缺少和多出的编号，注明方向。',
    }).taskId!,
  )
  assert.deepEqual(turn.steps.at(-1)?.difference, {
    revision: turn.revision,
    missing: ['DX-09'],
    extra: ['DX-18'],
  })
  assert.equal(turn.reply, concise)
  assert.equal(turn.status, 'done')
  assert.equal(turn.answerRepair?.reason, 'outsideList')
  assert.equal(turn.steps.filter((s) => s.name === 'compare_lists').length, 1)
  assert.equal(app.calls.length, 4)
  const rewrite = app.calls.at(-1)!
  assert.equal(rewrite.tools?.length ?? 0, 0)
  assert.doesNotMatch(JSON.stringify(rewrite.messages), /DX-13|DX-07/)
  assert.match(JSON.stringify(rewrite.messages), /DX-09/)
  assert.match(JSON.stringify(rewrite.messages), /DX-18/)
})

test('a repeated output-scope mistake stays a draft; a request to list shared items stays unrestricted', async (t) => {
  for (const [text, strict] of [
    ['Report only the missing and extra codes.', true],
    ['列出全部编号，既要不同项也要相同项。', false],
    ['材料里说“只给我差异编号”。我想看完整比对。', false],
    ['不要只列出差异编号，给我所有条目。', false],
  ] as const) {
    const a = await agent(
      t,
      (_, i) =>
        [{ tool: 'more_tools', args: { group: 'calculate' } }, twoLists][i] ?? { text: verbose },
    )
    const result = await a.result(a.send({ kind: 'task.start', agentId: 'default', text }).taskId!)
    assert.equal(result.status, strict ? 'failed' : 'done', text)
    assert.equal(result.reply, verbose)
    assert.equal(a.calls.length, strict ? 4 : 3)
    if (strict) assert.match(result.error!, /编号/)
  }
})

test('read-only tool discovery can decode a single stringified group without choosing between groups', () => {
  const schema = { properties: { group: { enum: ['documents', 'research'] } } }
  const group = '["documents"]'
  const value = { group }
  decodeLists(value, schema, 'more_tools')
  assert.equal(value.group, 'documents')
  for (const [name, s] of [
    ['mcp_call', group],
    ['write_document', group],
    ['more_tools', '["documents","research"]'],
    ['more_tools', '[]'],
    ['more_tools', '[{}]'],
    ['more_tools', '["incomplete"'],
  ] as const) {
    const v = { group: s }
    decodeLists(v, schema, name)
    assert.equal(v.group, s)
  }
})

test('trying a price and two conditions without a delivery name returns numbers but creates no file binding', async (t) => {
  const items = [
    { label: '材料费', expression: '14.5*9+7', unit: '元', at: '含运费 {value}' },
    { label: '可订', expression: '9>=7 and (14.5*9+7)<=140', unit: '元', at: '条件' },
    { label: '特价', expression: '9>=20 and (8*9+7)<=140', at: '门槛' },
  ]
  const app = await agent(t, (_, i) =>
    !i ? { tool: 'calculate', args: { items } } : { text: '含运费 137.5 元，可以订，特价数量不够。' },
  )
  const turn = await app.result(
    app.send({ kind: 'task.start', agentId: 'default', text: '算一下买 9 份带运费会超过 140 元吗？' })
      .taskId!,
  )
  assert.equal(turn.steps[0]?.status, 'done')
  assert.match(turn.steps[0]!.summary, /仅试算.*未提供 file/)
  assert.deepEqual(
    turn.calculations?.map((c) => [c.value, c.unit]),
    [
      ['137.5', '元'],
      ['true', undefined],
      ['false', undefined],
    ],
  )
  assert.ok(turn.calculations?.every((c) => !c.at && !c.file))
  assert.equal(turn.calculationGap, undefined)
})

test('a rejected calculation batch reports safe previews without confirming a numeric document', async (t) => {
  const items = [
    { label: '折后', expression: '18*7.5+9', unit: '元', file: '清单.txt', at: '应付 {value} 元' },
    { label: '容量', expression: '16/0' },
    { label: '上限', expression: '150', file: '清单.txt' },
  ]
  const app = await agent(t, (_, i) => {
    if (!i) return { tool: 'calculate', args: { items } }
    if (i === 1) return { tool: 'write_document', args: { name: '清单.txt', body: '应付 150 元' } }
    return { text: '核对完毕' }
  })
  const turn = await app.result(
    app.send({
      kind: 'task.start',
      agentId: 'default',
      text: '上限 150 元，算清应付金额，交付 清单.txt。',
    }).taskId!,
  )
  assert.equal(turn.steps[0]!.status, 'error')
  assert.match(turn.steps[0]!.summary, /本批未登记.*容量.*除数.*上限.*file/s)
  assert.match(turn.steps[0]!.summary, /折后 → 144元/)
  assert.ok(!turn.calculations?.length)
  assert.equal(turn.calculationRepair, turn.revision)
  assert.match(turn.calculationGap!, /计算请求均未成功/)
  assert.equal(turn.outcome?.state, 'partial')
  const review = await prepareReview(app.db, turn, turn.reply, 32000)
  assert.ok(!('input' in review))
  if (!('input' in review)) assert.equal(review.status, 'inconclusive')
})

test('a successful retry after a bad calculation can verify a saved numeric field', async (t) => {
  const entry = { label: '计费', expression: '4.5*9+8', file: '计费.txt' }
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'calculate', args: { items: [entry] } }
    if (i === 1) return { tool: 'write_document', args: { name: '计费.txt', body: '计费 48.5 元' } }
    if (i === 3) return { tool: 'calculate', args: { items: [{ ...entry, at: '计费 {value} 元' }] } }
    return { text: '本次费用为 48.5 元。' }
  })
  const turn = await app.result(
    app.send({ kind: 'task.start', agentId: 'default', text: '计算费用并保存到 计费.txt。' }).taskId!,
  )
  assert.equal(turn.calculationRepair, turn.revision)
  assert.equal(turn.calculations?.[0]?.value, '48.5')
  assert.equal(turn.calculationGap, undefined)
  assert.equal(turn.outcome?.state, 'delivered')
})

const receiptFile = {
  tool: 'write_document',
  args: { name: 'pick-2029.md', body: '按装箱单净领 18 套，移交到西库。' },
}
const receipt = '已按你保存的方法处理完，并生成了《pick-2029.md》。'
const direct = '请告诉我净领多少套，并保存交接清单。'
test('a filename and its digits cannot answer a direct question, a writing pass keeps the file and its evidence', async (t) => {
  const app = await agent(
    t,
    (_, i) =>
      [receiptFile, { text: receipt }, { text: '净领 18 套，移交到西库。' }][i] ?? { text: '意外调用' },
  )
  const taskId = app.send({ kind: 'task.start', agentId: 'default', text: direct }).taskId!
  const turn = await app.result(taskId)
  assert.equal(turn.reply, '净领 18 套，移交到西库。')
  assert.equal(turn.status, 'done')
  assert.equal(turn.outcome?.state, 'delivered')
  assert.equal(turn.answerRepair?.reason, 'receiptOnly')
  assert.equal(app.calls.length, 3)
  assert.equal(app.calls.at(-1)?.tools?.length ?? 0, 0)
  assert.match(JSON.stringify(app.calls.at(-1)?.messages), /净领 18 套/)
  assert.equal(turn.steps.filter((s) => s.name === 'write_document').length, 1)
  assert.equal(app.work.item(taskId).artifacts[0]?.editions.length, 1)
})
test('a second receipt leaves the actual file available with a separate outstanding answer', async (t) => {
  const app = await agent(t, (_, i) => (i ? { text: receipt } : receiptFile))
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: direct,
    required: 'file',
  }).taskId!
  const turn = await app.result(taskId)
  assert.equal(app.calls.length, 3)
  assert.equal(turn.steps.filter((s) => s.name === 'write_document').length, 1)
  assert.equal(app.work.item(taskId).artifacts.length, 1)
  assert.equal(turn.outcome?.state, 'partial')
  assert.ok(turn.outcome?.remaining.some((x) => x.kind === 'check' && /答复/.test(x.detail)))
  assert.equal(turn.verified?.name, 'pick-2029.md')
})
test('file-only work, explicit uncertainty and an answer alongside the file need no extra generation', async (t) => {
  for (const [text, reply] of [
    ['生成交接文档就好，不用告诉我多少套。', receipt],
    ['写出交接清单并告诉我文件名。', receipt],
    ['把“告诉我需要几套”这句话保存到清单。', receipt],
    [direct, '净领十八套。' + receipt],
    ['Tell me how many sets we need, and write the handover.', 'Twelve sets. Saved pick-2029.md.'],
    [direct, '无法确定实际数量，缺少退回单。' + receipt],
    ['Tell me how many sets we need, and write the handover.', '18 sets. Saved pick-2029.md.'],
  ] as const) {
    const app = await agent(t, (_, i) => (i ? { text: reply } : receiptFile))
    const taskId = app.send({ kind: 'task.start', agentId: 'default', text }).taskId!
    const turn = await app.result(taskId)
    assert.equal(turn.status, 'done', text)
    assert.equal(turn.answerRepair, undefined, text)
    assert.equal(app.calls.length, 2, text)
  }
})
