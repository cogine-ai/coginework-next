import type { Selection } from '../../protocol/analysis.ts'
import { check } from '../errors.ts'
import { columnIndex, testColumn, sortable } from './analysis.ts'

// Work in records, not printed lines. Preserve duplicate values, leading
// zeros, whitespace and embedded breaks. A join never silently fans out.
export function select(rows: string[][], rule: Selection, other?: string[][]) {
  const columns = [...(rows[0] ?? [])]
  check(columns.length, 'no_table', '没有读到表头')
  const labels = [...columns]
  let data = rows.slice(1)
  const join = rule.join
  if (join) {
    check(other?.length, 'no_table', '没有读到关联表头')
    const right = other[0]!
    const from = columnIndex(columns, join.key)
    const match = columnIndex(right, join.match)
    const lookup = new Map<string, string[]>()
    for (const row of other.slice(1)) {
      const id = row[match]
      check(
        id?.trim() && !lookup.has(id),
        'duplicate_key',
        '关联表的 ' + join.match + ' 需要唯一且不为空，请先核对重复值。',
      )
      lookup.set(id!, row)
    }
    const merged: string[][] = []
    const width = columns.length
    columns.push(...right.map((h) => 'other.' + h))
    labels.push(...right)
    for (const row of data) {
      const hit = lookup.get(row[from] ?? '')
      if (join.mode === 'absent' ? hit : !hit && join.mode !== 'left') continue
      // Sparse workbook rows can end before the last header. Never shift a joined cell.
      const combined = row.slice(0, width)
      while (combined.length < width) combined.push('')
      if (hit) combined.push(...hit)
      merged.push(combined)
    }
    data = merged
  }
  // Qualifiers identify source columns and are never part of an inferred header.
  // Prefer literal column names (including ones beginning with "other.").
  const resolve = (key: string) =>
    join && !columns.includes(key) && columns.includes('other.' + key) ? 'other.' + key : key
  const index = rule.columns.map((k) => columnIndex(columns, resolve(k)))
  const names = rule.headers ?? index.map((i) => labels[i]!)
  check(
    names.length === rule.columns.length &&
      new Set(names).size === names.length &&
      names.every((n) => n.trim()),
    'bad_header',
    '请给每一列唯一且非空的输出表头。',
  )
  const tests = rule.filters.map((f) => testColumn({ ...f, column: resolve(f.column) }, columns, true))
  const selected = data.filter((r, i) => tests.every((fn) => fn(r, i + 2)))
  if (rule.orderBy) {
    const by = columnIndex(columns, resolve(rule.orderBy))
    const direction = rule.order?.toLowerCase().endsWith('desc') ? -1 : 1
    const sort = (row: string[]) =>
      rule.order?.startsWith('numeric') ? sortable(row[by] ?? '', rule.orderBy!) : (row[by] ?? '')
    const values = new Map(selected.map((r) => [r, sort(r)]))
    selected.sort((a, b) => {
      const left = values.get(a)!,
        right = values.get(b)!
      return (left < right ? -1 : left > right ? 1 : 0) * direction
    })
  } else check(!rule.order, 'bad_sort', '排序还需要指定 orderBy 列。')
  const result = [names]
  let size = 0
  for (const row of selected) {
    const values = index.map((i) => row[i] ?? '')
    for (const value of values) size += value.length + 1
    check(size <= 600000, 'too_large', '筛选结果超过 60 万字符，请缩小范围。')
    result.push(values)
  }
  return result
}
export function delimited(name: string, rows: string[][]) {
  const delimiter = /\.tsv$/i.test(name) ? '\t' : ','
  const escape = (s: string) =>
    !s || s !== s.trim() || s.includes(delimiter) || /["\r\n]/.test(s)
      ? '"' + s.replaceAll('"', '""') + '"'
      : s
  return rows.map((row) => row.map(escape).join(delimiter)).join('\n') + '\n'
}

// Compare parsed bytes against a fresh projection. Row counts and sets
// alone miss swaps, duplicates, transposed fields and changed headers.
export function difference(expected: string[][], actual: string[][]) {
  const row = (value?: string[]) => (value ? JSON.stringify(value).slice(0, 260) : '（无此行）')
  for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
    const a = expected[i],
      b = actual[i]
    if (!a || !b || a.length !== b.length || a.some((cell, n) => cell !== b[n]))
      return (i ? '第 ' + (i + 1) + ' 行' : '表头') + '应为 ' + row(a) + '，读回 ' + row(b) + '。'
  }
}
