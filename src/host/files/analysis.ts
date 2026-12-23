import type { Language } from '../../protocol/language.ts'
import * as labelsEn from '../../protocol/tables-english.ts'
import {
  type Analysis,
  type Metric,
  type Predicate,
  expression,
  metricTitle,
  describe,
} from '../../protocol/analysis.ts'
import { check } from '../errors.ts'
import { cell, main, line, packBook } from './xlsx.ts'

const scale = 1000000n
// Parse before aggregation, including numeric comparisons. Blank inputs are not zero.
function amount(value: string, where: string) {
  const s = value.trim().replace(/^[¥￥$]\s*/, '')
  check(
    s.length <= 30 && /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,6})?$/.test(s),
    'invalid_number',
    where + ' 需要数字（最多 6 位小数），收到 ' + (s.slice(0, 40) || '空白'),
    422,
  )
  const [whole, frac = ''] = s.replaceAll(',', '').replace(/^[+-]/, '').split('.')
  const v = BigInt(whole! + frac.padEnd(6, '0')) * (s[0] === '-' ? -1n : 1n)
  decimal(v)
  return v
}
function decimal(units: bigint) {
  // Excel stores only 15 significant decimal digits.
  const abs = (units < 0n ? -units : units).toString()
  check(
    abs.length <= 19 && abs.replace(/0+$/, '').length <= 15,
    'too_large',
    '数值超过 Excel 有效精度，请换用更大单位或拆分',
    422,
  )
  return Number(units) / Number(scale)
}
function divide(units: bigint, divisor: bigint) {
  return (units + (units < 0n ? -1n : 1n) * (divisor / 2n)) / divisor
}
function aggregate(metric: Metric, values: bigint[]) {
  if (metric.op === 'min') return values.reduce((a, b) => (a < b ? a : b))
  if (metric.op === 'max') return values.reduce((a, b) => (a > b ? a : b))
  const sum = values.reduce((a, b) => a + b, 0n)
  return metric.op === 'average' ? divide(sum, BigInt(values.length)) : sum
}

type Entry = { record: number; values: bigint[]; results: bigint[] }
type Bucket = { group: string[]; entries: Entry[] }
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
function col(i: number) {
  return letters[i]!
}
function header(labels: string[]) {
  return line(1, labels.map((s, i) => cell(col(i) + '1', s, 2)).join(''), 32)
}
function grid(width: number, lines: string[], footer?: string[]) {
  const last = lines.length + 1
  const notes =
    footer?.map((text, i) => line(last + i + 1, cell('A' + (last + i + 1), text, 6))).join('') ?? ''
  const merge = footer
    ? ' <mergeCells count="' +
      footer.length +
      '">' +
      footer
        .map(
          (_, i) =>
            '<mergeCell ref="A' + (last + i + 1) + ':' + col(width - 1) + (last + i + 1) + '"/>',
        )
        .join('') +
      '</mergeCells>'
    : ''
  return `<worksheet xmlns="${main}"><sheetViews><sheetView showGridLines="0" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${width}" width="24" customWidth="1"/></cols><sheetData>${lines.join('')}${notes}</sheetData>${merge}</worksheet>`
}

export function analyze(rows: string[][], request: Analysis, source: string, language?: Language) {
  const { metrics = [], groupBy = [], filters = [] } = request
  const columns = (rows[0] ?? []).map((x) => x.trim())
  check(columns.length > 0 && rows.length > 1, 'empty_sheet', '第一行需为表头，后面至少有一条记录', 422)
  check(rows.length <= 20001, 'too_large', '每次最多分析 2 万条记录', 413)
  check(
    new Set(groupBy).size === groupBy.length &&
      new Set(metrics.map(metricTitle)).size === metrics.length,
    'duplicate',
    '请删除重复分组或重复指标',
    422,
  )
  const lookup = (key: string) => columnIndex(columns, key)
  const grouped = groupBy.map(lookup)
  const inputs = [
    ...new Set(
      metrics.flatMap((m) => [
        m.column,
        ...(m.multiply ? [m.multiply] : m.subtract ? [m.subtract] : []),
      ]),
    ),
  ]
  const indices = inputs.map(lookup)
  const conditions = filters.map((f) => testColumn(f, columns))
  const buckets = new Map<string, Bucket>()
  for (const [index, row] of rows.entries()) {
    if (!index || !row.some((x) => x.trim()) || !conditions.every((f) => f(row, index + 1))) continue
    const group = grouped.map((i) => row[i]?.trim() ?? '')
    check(
      group.every((v) => v.length <= 300),
      'long_label',
      '分组名称超过 300 字，请换列分组',
      422,
    )
    const key = JSON.stringify(group)
    const bucket = buckets.get(key) ?? { group, entries: [] }
    const values = indices.map((i, j) => amount(row[i] ?? '', '第 ' + (index + 1) + ' 行 ' + inputs[j]))
    const results = metrics.map((m) => {
      const value = values[inputs.indexOf(m.column)]!
      if (m.multiply) return divide(value * values[inputs.indexOf(m.multiply)]!, scale)
      if (m.subtract) return value - values[inputs.indexOf(m.subtract)]!
      return value
    })
    bucket.entries.push({ record: index + 1, values, results })
    buckets.set(key, bucket)
    check(buckets.size <= 500, 'too_many_groups', '超过 500 个分组，请先筛选或换列分组', 422)
  }
  check(buckets.size, 'no_match', '没有符合条件的记录，请核对筛选值', 422)
  return workbook([...buckets.values()], inputs, request, source, rows.length - 1, language)
}

// A sheet is a reproducible snapshot of a selection. Groups stay in first-seen order.
// Recalculate the grand total from all underlying values, never from group averages.
function workbook(
  buckets: Bucket[],
  inputs: string[],
  request: Analysis,
  source: string,
  available: number,
  language?: Language,
) {
  const english = language === 'en'
  const { metrics = [], groupBy = [] } = request
  const labels = [
    ...(groupBy.length ? groupBy : [english ? 'Scope' : '范围']),
    english ? 'Row count' : '记录数',
    ...metrics.map(english ? labelsEn.metricTitle : metricTitle),
  ]
  const calculated = metrics.filter((m) => m.multiply || m.subtract)
  const columns = [
    english ? 'Source row' : '原记录',
    ...groupBy,
    ...inputs,
    ...calculated.map(expression),
  ]
  if (columns.length === 1) columns.push(english ? 'Status' : '记录标记')
  const numeric = (name: string) => 1 + groupBy.length + inputs.indexOf(name)
  const derived = (m: Metric) => columns.length - calculated.length + calculated.indexOf(m)
  const detail = [header(columns)],
    overview = [header(labels)]
  const cache: (string | number)[][] = []
  function summary(group: string[], entries: Entry[], first: number, total = false) {
    const n = overview.length + 1
    const last = first + entries.length - 1
    const range = (i: number) => 'Data!' + col(i) + first + ':' + col(i) + last
    const start = labels.length - metrics.length - 1
    const dims = total
      ? [english ? 'All records' : '全部记录', ...Array<string>(start - 1).fill('')]
      : group
    const output = dims.map((s, i) => cell(col(i) + n, s, total ? 5 : 0))
    output.push(cell(col(start) + n, entries.length, total ? 5 : 0, 'COUNT(' + range(0) + ')'))
    const values = metrics.map((m, j) => {
      const result = decimal(
        aggregate(
          m,
          entries.map((e) => e.results[j]!),
        ),
      )
      const i = calculated.includes(m) ? derived(m) : numeric(m.column)
      output.push(
        cell(
          col(start + 1 + j) + n,
          result,
          total ? 5 : 0,
          'ROUND(' + m.op.toUpperCase() + '(' + range(i) + '),6)',
        ),
      )
      return result
    })
    overview.push(line(n, output.join(''), total ? 30 : 23))
    cache.push([...dims, entries.length, ...values])
  }
  const all: Entry[] = []
  let size = 0
  for (const bucket of buckets) {
    const first = detail.length + 1
    for (const item of bucket.entries) {
      const n = detail.length + 1
      const cells = [cell('A' + n, item.record)]
      if (!groupBy.length && !inputs.length) cells.push(cell('B' + n, english ? 'Included' : '已计入'))
      bucket.group.forEach((s, i) => cells.push(cell(col(i + 1) + n, s)))
      item.values.forEach((v, i) => cells.push(cell(col(groupBy.length + 1 + i) + n, decimal(v))))
      calculated.forEach((m) => {
        const left = col(numeric(m.column)) + n
        const right = col(numeric(m.subtract ?? m.multiply!)) + n
        const formula = 'ROUND(' + left + (m.subtract ? '-' : '*') + right + ',6)'
        cells.push(cell(col(derived(m)) + n, decimal(item.results[metrics.indexOf(m)]!), 5, formula))
      })
      const text = line(n, cells.join(''))
      size += text.length
      check(size <= 11000000, 'too_large', '明细规模过大，请缩小筛选范围或减少计算列', 413)
      detail.push(text)
      all.push(item)
    }
    if (groupBy.length) summary(bucket.group, bucket.entries, first)
  }
  summary([], all, 2, true)
  const footer = english
    ? [
        'Source  ' + source,
        labelsEn.describe(request),
        'Edit values on the Data sheet. Filters and groups are fixed from the source.',
      ]
    : ['来源  ' + source, describe(request), 'Data 页可修改数值。筛选和分组按原件固定。']
  const file = packBook([
    { name: english ? 'Summary' : '汇总', body: grid(labels.length, overview, footer) },
    { name: 'Data', body: grid(columns.length, detail) },
  ])
  return {
    kind: 'analysis' as const,
    spec: request,
    file,
    labels,
    groups: cache.slice(0, -1),
    total: cache.at(-1)!,
    rows: all.length,
    available,
  }
}

export function columnIndex(columns: string[], key: string) {
  const i = columns.indexOf(key)
  check(
    i >= 0 && i === columns.lastIndexOf(key),
    'bad_column',
    (i < 0 ? '没有找到列 ' : '重名列 ') + key + '，请核对表头',
    422,
  )
  return i
}
export function testValue(f: Predicate) {
  const threshold = ['eq', 'ne', 'contains'].includes(f.op) ? 0n : amount(f.value, '筛选值')
  check(f.op !== 'contains' || !!f.value, 'bad_filter', '请填写包含的文字', 422)
  return (value: string, n: number) => {
    if (f.op === 'eq') return value === f.value
    if (f.op === 'ne') return value !== f.value
    if (f.op === 'contains') return value.includes(f.value)
    const num = amount(value, '第 ' + n + ' 行 ' + f.column)
    return f.op === 'gt'
      ? num > threshold
      : f.op === 'lt'
        ? num < threshold
        : f.op === 'gte'
          ? num >= threshold
          : num <= threshold
  }
}
export function testColumn(f: Predicate, columns: string[], exact = false) {
  const i = columnIndex(columns, f.column)
  const matches = testValue(f)
  return (row: string[], n: number) => {
    const value = row[i] ?? ''
    return matches(exact ? value : value.trim(), n)
  }
}
export function sortable(value: string, column: string) {
  return amount(value, column)
}
