import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { select, delimited, difference } from '../src/host/files/select.ts'
import { parseTable } from '../src/host/files/tables.ts'
import { attach, connectRoot, readResource } from '../src/host/files/resources.ts'
import type { Selection } from '../src/protocol/analysis.ts'

test('verify the parsed output, preserving exact values, duplicate rows, stable numeric order and missing joins', () => {
  const source = [
    ['code', 'qty', 'type'],
    ['08', '7', 'K'],
    ['03', '11', 'K'],
    ['01', '11', 'K'],
    ['07', '88', 'K+'],
    ['05', '20', 'K'],
  ]
  const ref = [
    ['tag', 'label'],
    ['01', '  Coloured'],
    ['08', 'A,B'],
    ['03', 'Line\n"2"'],
    ['07', 'foil'],
  ]
  const plan: Selection = {
    join: { source: 'tags', key: 'code', match: 'tag' },
    orderBy: 'qty',
    order: 'numericDesc',
    columns: ['code', 'other.label', 'qty'],
    headers: ['id', 'caption', 'quantity'],
    filters: [{ column: 'type', op: 'eq', value: 'K' }],
  }
  const wanted = select(source, plan, ref)
  assert.deepEqual(wanted, [
    ['id', 'caption', 'quantity'],
    ['03', 'Line\n"2"', '11'],
    ['01', '  Coloured', '11'],
    ['08', 'A,B', '7'],
  ])
  for (const name of ['check.csv', 'check.tsv']) {
    const actual = parseTable(name, Buffer.from(delimited(name, wanted)), undefined, true)
    assert.equal(difference(wanted, actual), undefined)
    actual[1] = actual[2]!
    assert.match(difference(wanted, actual)!, /第 2 行/)
  }
  assert.throws(() => select(source, plan, [...ref, ['08', 'two']]), /唯一/)
  assert.throws(
    () =>
      select(
        [
          ['code', 'type', 'type', 'qty'],
          ['03', 'K', 'K+', '1'],
        ],
        plan,
        ref,
      ),
    /重名/,
  )
  assert.deepEqual(select(source, { ...plan, join: { ...plan.join!, mode: 'absent' } }, ref).slice(1), [
    ['05', '', '20'],
  ])
  assert.deepEqual(select([['key'], ['77'], ['77']], { columns: ['key'], filters: [] }), [
    ['key'],
    ['77'],
    ['77'],
  ])
})

test('joined labels, lookup names, literal dotted names and sparse workbook rows stay distinct', () => {
  const left = [
    ['id', 'lamp', 'other.room'],
    ['c', '雾'],
    ['a', '暗', '二楼'],
    ['b', '明'],
  ]
  const right = [
    ['ref', 'lamp', 'meter'],
    ['a', '白', '20'],
    ['b', '绿', '1'],
    ['c', '橙', '3'],
  ]
  const plan: Selection = {
    join: { source: 'lamps', key: 'id', match: 'ref' },
    columns: ['id', 'other.room', 'other.lamp', 'meter'],
    filters: [{ column: 'meter', op: 'gt', value: '2' }],
    orderBy: 'meter',
    order: 'numericAsc',
  }
  const wanted = [
    ['id', 'other.room', 'lamp', 'meter'],
    ['c', '', '橙', '3'],
    ['a', '二楼', '白', '20'],
  ]
  assert.deepEqual(select(left, plan, right), wanted)
  assert.deepEqual(
    select(left, { ...plan, columns: ['id', 'other.room', 'other.lamp', 'other.meter'] }, right),
    wanted,
  )
  assert.deepEqual(select(left, { columns: ['other.room'], filters: [] })[0], ['other.room'])
  const both = { ...plan, columns: ['lamp', 'other.lamp'] }
  assert.throws(() => select(left, both, right), /唯一且非空/)
  assert.deepEqual(select(left, { ...both, headers: ['室内', '室外'] }, right), [
    ['室内', '室外'],
    ['雾', '橙'],
    ['暗', '白'],
  ])
  assert.throws(
    () =>
      select(
        [
          ['id', 'other.lamp'],
          ['a', '黄'],
        ],
        { ...plan, columns: ['other.lamp'] },
        right,
      ),
    /重名/,
  )
})

test('the file delivered by select_rows uses real source headers without tool syntax', async (t) => {
  const lookup = 'districts.csv'
  const a = await agent(
    t,
    (_, i) =>
      [
        read,
        { tool: 'read_material', args: { source: lookup } },
        {
          tool: 'select_rows',
          args: {
            source,
            name,
            filters: [],
            columns: ['code', 'other.district'],
            join: { source: lookup, key: 'code', match: 'key' },
          },
        },
      ][i] ?? done,
  )
  const files = [
    attach(a.db, source, Buffer.from('code\n007\n008\n')).id,
    attach(a.db, lookup, Buffer.from('key,district\n008,East\n007,"North, Side"\n')).id,
  ]
  const id = a.send({
    kind: 'task.start',
    text: '按 code 关联地区，导出 report.csv，列名为 code 和 district。',
    files,
    agentId: 'default',
  }).taskId!
  const turn = await a.result(id)
  assert.equal(turn.outcome?.state, 'delivered', JSON.stringify(turn.steps))
  assert.equal(turn.tableChecks?.at(-1)?.result, 'matched')
  const output = a.work.item(id).artifacts[0]!.editions.at(-1)!.resource
  const actual = parseTable(name, readResource(a.db, output), undefined, true)
  assert.deepEqual(actual, [
    ['code', 'district'],
    ['007', 'North, Side'],
    ['008', 'East'],
  ])
  assert.match(difference(actual, [['code', 'other.district'], ...actual.slice(1)])!, /表头/)
})

const source = 'input.csv',
  name = 'report.csv'
const filters = [{ column: 'state', op: 'eq', value: 'yes' }]
const instruction = '读取 input.csv，仅保留 state 恰为 yes 的 code 列，交付 report.csv。'
const data = 'code,state\n034,yes\n003,yes?\n020,no\n065,yes\n'
const selectCall = (mode: string, version?: number) => ({
  tool: 'select_rows',
  args: { source, name, columns: ['code'], filters, mode, version },
})
const read = { tool: 'read_material', args: { source } }
const draft = { tool: 'write_document', args: { name, body: 'code\n034\n003\n065\n' } }
const done = { text: '已经准确核对全部行。' }
for (const repair of [true, false])
  test(
    'a hand-written export is compared and only an exact revised copy can pass · repair ' + repair,
    async (t) => {
      const a = await agent(
        t,
        (_, i) =>
          [read, draft, selectCall('check'), done, repair ? selectCall('repair', 1) : done][i] ?? done,
      )
      const id = attach(a.db, source, Buffer.from(data)).id
      const taskId = a.send({
        kind: 'task.start',
        text: instruction,
        files: [id],
        agentId: 'default',
      }).taskId!
      const turn = await a.result(taskId)
      const file = a.work.item(taskId).artifacts[0]!
      assert.equal(turn.tableChecks?.[0]?.result, 'different', JSON.stringify(turn.steps))
      assert.match(turn.tableChecks[0]!.detail, /003/)
      assert.equal(file.version, repair ? 2 : 1)
      assert.equal(turn.outcome?.state, repair ? 'delivered' : 'partial')
      if (repair) {
        assert.equal(turn.tableChecks.at(-1)?.hash, file.editions[1]!.resource.hash)
        assert.equal(turn.tableChecks.at(-1)?.result, 'matched')
        assert.equal(readResource(a.db, file.editions[1]!.resource).toString(), 'code\n034\n065\n')
      } else {
        assert.doesNotMatch(turn.reply, /准确核对/)
        assert.match(turn.reply, /草稿/)
      }
    },
  )
test('a post-check source change invalidates an otherwise correct selection and survives reopening', async (t) => {
  const root = temp(t),
    path = join(root, source)
  writeFileSync(path, data)
  const a = await agent(t, (_, i) => {
    if (!i) return read
    if (i === 1) return selectCall('create')
    writeFileSync(path, data + '008,yes\n')
    return done
  })
  const taskId = a.send({
    kind: 'task.start',
    text: instruction,
    roots: [connectRoot(a.db, root).id],
    agentId: 'default',
  }).taskId!
  const turn = await a.result(taskId)
  assert.equal(turn.tableChecks?.[0]?.result, 'matched')
  assert.equal(turn.outcome?.state, 'partial')
  assert.match(turn.tableGaps?.[0]?.detail ?? '', /换版/)
  await a.restart()
  assert.equal(a.work.item(taskId).task.outcome?.state, 'partial')
})
test('compact initial disclosure can expand the real tools and complete a new artifact in the same Pi turn', async (t) => {
  const a = await agent(
    t,
    (_, i) =>
      [
        { tool: 'more_tools', args: { group: 'documents' } },
        { tool: 'write_document', args: { name: 'tone.md', body: '晚风很好' } },
      ][i] ?? { text: '已保存。' },
    true,
  )
  const taskId = a.send({
    kind: 'task.start',
    text: '把这一句留下来，晚风很好。',
    agentId: 'default',
  }).taskId!
  const turn = await a.result(taskId)
  assert.deepEqual(
    a.calls[0]?.tools?.map((c) => c.function.name),
    ['more_tools'],
  )
  assert.ok(a.calls[1]?.tools?.some((c) => c.function.name === 'write_document'))
  assert.equal(turn.outcome?.state, 'delivered')
  assert.equal(a.work.item(taskId).artifacts[0]?.name, 'tone.md')
})
