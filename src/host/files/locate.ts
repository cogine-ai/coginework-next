import {
  address,
  coordinates,
  cellPageChars,
  matchesPerPage,
  type CellPage,
  type FieldSample,
  type MatchPage,
  type MaterialHit,
  type TablePreview,
  type TextPreview,
  type Worksheet,
} from '../../protocol/material.ts'
import { check } from '../errors.ts'

type Grid = Worksheet & { rows: string[][] }
export type Lookup = { query: string; offset: number } | { cell: string; offset: number }
type Segment = { text: string; start?: number; cell?: string; page?: number }

const maxHits = 10000
const scanBudget = 64000000 // Also bound repeated XLSX shared strings after expansion.

function boundary(text: string, pos: number) {
  const ch = text.charCodeAt(pos)
  if (ch >= 0xdc00 && ch <= 0xdfff) {
    const prev = text.charCodeAt(pos - 1)
    if (prev >= 0xd800 && prev <= 0xdbff) return pos - 1
  }
  return pos
}
export function textPage(text: string, offset: number, limit: number): TextPreview {
  const from = boundary(text, Math.min(text.length, offset))
  // Preserve full surrogate pairs even when the requested page is one unit wide.
  const to = Math.min(text.length, offset + limit)
  const end = boundary(text, to)
  return {
    kind: 'text',
    text: text.slice(from, end > from ? end : from + 2),
    offset: from,
    count: text.length,
  }
}

export function tablePage(data: Grid, offset: number, limit: number, needle?: string): TablePreview {
  const { rows, ...tab } = data
  const start = Math.min(offset, rows.length)
  let remaining = 420000
  const clipped: string[] = []
  const slice = rows.slice(start, start + limit).map((row, r) =>
    row.map((text, c) => {
      const size = Math.min(3000, remaining)
      if (text.length <= size) {
        remaining -= text.length
        return text
      }
      clipped.push(address(start + r, c))
      const end = boundary(text, size)
      remaining -= end
      return text.slice(0, end) + '…'
    }),
  )
  return {
    kind: 'table',
    ...(needle && start === 0 ? { exact: singleMatch(data, needle) } : {}),
    ...tab,
    rows: slice,
    ...(start && rows[0]
      ? { headings: rows[0].map((s) => (s.length > 96 ? s.slice(0, boundary(s, 96)) + '…' : s)) }
      : {}),
    count: rows.length,
    offset: start,
    ...(clipped.length ? { clipped } : {}),
  }
}
function* cells(rows: string[][]): Generator<Segment> {
  for (const [r, row] of rows.entries())
    for (const [c, text] of row.entries()) if (text) yield { text, cell: address(r, c) }
}

function neighbors(rows: string[][], cell: string, includeSelf: boolean): FieldSample[] {
  const { row, column } = coordinates(cell)!
  const adjacent = rows[row]!
  const clip = (text: string, limit: number) =>
    text.length <= limit ? text : text.slice(0, boundary(text, limit)) + '…'
  const fields: FieldSample[] = []
  for (let c = Math.max(0, column - 3); c <= Math.min(adjacent.length - 1, column + 3); c++) {
    if ((c === column && !includeSelf) || !adjacent[c]) continue
    const label = row > 0 ? rows[0]?.[c] : ''
    fields.push({
      cell: address(row, c),
      label: clip(label ?? '', 20),
      value: clip(adjacent[c]!, c === column ? 80 : 40),
    })
  }
  return fields
}

// Return a concrete row only when the entire value occurs once in the
// single visible sheet. A partial scan or a longer ID with the same prefix
// cannot establish that. The normal page remains available in all cases.
function singleMatch(data: Grid, needle: string) {
  if ((data.sheets?.length ?? 1) !== 1) return
  let cell: string | undefined,
    remaining = scanBudget
  for (const field of cells(data.rows)) {
    remaining -= field.text.length
    if (remaining < 0) return
    if (!field.text.includes(needle)) continue
    if (field.text !== needle || cell) return
    cell = field.cell
  }
  if (!cell || coordinates(cell)?.row === 0) return
  return { cell, fields: neighbors(data.rows, cell, true) }
}

export function lookupTable(data: Grid, lookup: Lookup): MatchPage | CellPage {
  const { rows, ...tab } = data
  if ('query' in lookup) {
    const page = findIn(cells(rows), lookup)
    for (const hit of page.hits) {
      const fields = neighbors(rows, hit.cell!, false)
      if (fields.length)
        hit.neighbors = fields
          .map((f) => f.cell + (f.label ? ' ' + f.label : '') + '=' + f.value)
          .join(' · ')
    }
    return { ...tab, ...page }
  }
  const point = coordinates(lookup.cell)
  check(
    point && point.row < rows.length && rows.some((r) => point.column < r.length),
    'bad_cell',
    '单元格超出这张表的范围，请使用 A1 格式',
    422,
  )
  const value = rows[point.row]![point.column] ?? ''
  const { text, offset, count } = textPage(value, lookup.offset, cellPageChars)
  return { kind: 'cell', ...tab, cell: address(point.row, point.column), text, offset, count }
}

// Match within one cell or PDF page at a time. Never concatenate adjacent fields,
// use a user-supplied regex, or retain a hit for every occurrence in a large file.
export function findIn(
  parts: Iterable<Segment>,
  { query, offset }: { query: string; offset: number },
  notice?: string,
): MatchPage {
  check(query.length > 0, 'bad_query', '请输入查找内容', 400)
  const hits: MaterialHit[] = []
  let count = 0,
    capped = false,
    remaining = scanBudget
  scan: for (const { text, cell, page, start = 0 } of parts) {
    if (text.length > remaining) {
      notice = '已达到展开文字上限，只列出已检查范围的匹配。可按地址读取其他单元格。'
      break
    }
    remaining -= text.length
    for (let pos = 0; ;) {
      const i = text.indexOf(query, pos)
      if (i < 0) break
      if (count === maxHits) {
        capped = true
        break scan
      }
      pos = i + query.length
      if (count >= offset && hits.length < matchesPerPage) {
        const left = boundary(text, Math.max(0, i - 64))
        const right = boundary(text, Math.min(text.length, pos + 64))
        hits.push({
          offset: start + i,
          cell,
          page,
          before: (left > 0 ? '…' : '') + text.slice(left, i),
          match: query,
          after: text.slice(pos, right) + (right < text.length ? '…' : ''),
        })
      }
      count++
    }
  }
  return { kind: 'matches', hits, offset, count, capped, notice }
}
