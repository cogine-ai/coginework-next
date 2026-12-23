// The preview, find results and model all address the same immutable resource.
// Text positions are zero-based UTF-16 offsets. Cells use one-based A1 notation.
export type Worksheet = { sheet?: string; sheets?: string[] }
export type TextPreview = {
  kind: 'text'
  text: string
  offset: number
  count: number
  confidence?: number
  notice?: string
}
export type FieldSample = { cell: string; label: string; value: string }
export type RowSample = { reading: Reading; fields: FieldSample[] }
export type TablePreview = Worksheet & {
  kind: 'table'
  rows: string[][]
  offset: number
  count: number
  clipped?: string[]
  // First row retained as orientation when paging through long sheets.
  headings?: string[]
  exact?: { cell: string; fields: FieldSample[] }
}
export type Preview = TextPreview | TablePreview
export type MaterialHit = {
  offset: number
  before: string
  match: string
  after: string
  cell?: string
  page?: number
  neighbors?: string
}
export type MatchPage = Worksheet & {
  kind: 'matches'
  hits: MaterialHit[]
  offset: number
  count: number
  capped: boolean
  notice?: string
}
export type CellPage = Worksheet & {
  kind: 'cell'
  cell: string
  text: string
  offset: number
  count: number
}
export type ReadPoint = {
  // End is exclusive, in rows for a table, UTF-16 units for text or a cell.
  range?: { unit: 'row' | 'text' | 'cell' | 'match'; end: number; total: number; complete: boolean }
  sheet?: string
  cell?: string
  page?: number
  offset: number
  query?: string
  ordinal?: number
  count?: number
}
export type Reading = { resource: import('./views.ts').Resource; point: ReadPoint }
export const cellPageChars = 14000
export const matchesPerPage = 20
export const querySize = 160
export const tablePageRows = 150
export const textPageChars = 64000

export function address(row: number, column: number) {
  let label = ''
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label
  return label + (row + 1)
}
export function coordinates(cell: string) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,5})$/i.exec(cell)
  if (!match) return
  const column = [...match[1]!.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0)
  return { row: Number(match[2]) - 1, column: column - 1 }
}
