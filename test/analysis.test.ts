import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { analyze } from '../src/host/files/analysis.ts'
import { parseTable, workbookData, officeParts } from '../src/host/files/tables.ts'
import type { Analysis } from '../src/protocol/analysis.ts'

const hours = parseTable('hours.csv', readFileSync('examples/hours.csv'))
const spec: Analysis = {
  groupBy: ['团队'],
  filters: [{ column: '状态', op: 'eq', value: '已确认' }],
  metrics: [
    { column: '工时', op: 'sum', multiply: '单价' },
    { column: '工时', op: 'average' },
  ],
}
test('separate source sheet, stable record references, weighted average, arithmetic and native Excel formulas', () => {
  const out = analyze(hours, spec, 'hours.csv')
  assert.deepEqual(out.groups, [
    ['制作', 3, 1180, 3],
    ['策划', 1, 320, 2],
  ])
  assert.deepEqual(out.total, ['全部记录', 4, 1500, 2.75])
  assert.equal(out.available, 6)
  const summary = workbookData(out.file)
  assert.deepEqual(summary.sheets, ['汇总', 'Data'])
  assert.equal(summary.rows[3]![2], '1500')
  const detail = workbookData(out.file, 'Data')
  assert.deepEqual(
    detail.rows.slice(1).map((r) => r[0]),
    ['2', '5', '7', '3'],
  )
  const xml = officeParts(out.file, (n) => n.startsWith('xl/worksheets/'))
  assert.match(xml['xl/worksheets/sheet1.xml']!, /ROUND\(SUM\(Data!E2:E5\),6\)/)
  assert.match(xml['xl/worksheets/sheet1.xml']!, /ROUND\(AVERAGE\(Data!C2:C5\),6\)/)
  assert.match(xml['xl/worksheets/sheet2.xml']!, /ROUND\(C2\*D2,6\)/)
  assert.deepEqual(analyze(hours, spec, 'hours.csv').file, out.file)
})
test('two-level literal grouping, a precise difference, numeric conditions, formula-like text and counts', () => {
  const data = [
    ['月', '品种', '应付', '预付'],
    ['六月', '=2+2', '0.3', '0.1'],
    ['六月', '=2+2', '0.2', '0.3'],
    ['五月', 'B', '1,000', '100.001'],
  ]
  const spec: Analysis = {
    groupBy: ['月', '品种'],
    metrics: [
      { op: 'sum', column: '应付', subtract: '预付' },
      { op: 'min', column: '应付' },
      { op: 'max', column: '预付' },
    ],
  }
  const a = analyze(data, spec, '=1+1')
  assert.deepEqual(a.groups[0], ['六月', '=2+2', 2, 0.1, 0.2, 0.3])
  assert.deepEqual(a.total, ['全部记录', '', 3, 900.099, 0.2, 100.001])
  assert.deepEqual(
    analyze(data, { filters: [{ column: '预付', op: 'gte', value: '0.3' }] }, 'x').total,
    ['全部记录', 2],
  )
  assert.deepEqual(analyze(data, { groupBy: ['月'] }, 'x').groups, [
    ['六月', 2],
    ['五月', 1],
  ])
  const xml = officeParts(a.file, (n) => n.includes('/worksheets/'))
  for (const text of Object.values(xml)) assert.doesNotMatch(text, /<f>[^<]*2\+2/)
})
test('ambiguous inputs, missing values and empty groups cannot produce plausible but wrong statistics', () => {
  assert.throws(() => analyze(hours, { groupBy: ['不存在'] }, 'x'), /没有找到列/)
  assert.throws(
    () =>
      analyze(
        [
          ['A', 'A'],
          ['1', '2'],
        ],
        { groupBy: ['A'] },
        'x',
      ),
    /重名/,
  )
  assert.throws(
    () => analyze(hours, { ...spec, filters: [{ column: '状态', op: 'eq', value: '不在这' }] }, 'x'),
    /没有符合/,
  )
  for (const v of ['', '错误', '$0.0000001', '1,20'])
    assert.throws(
      () =>
        analyze(
          [
            ['X', '保留'],
            [v, 'ok'],
          ],
          { metrics: [{ column: 'X', op: 'sum' }] },
          'x',
        ),
      /第 2 行 X/,
    )
})
