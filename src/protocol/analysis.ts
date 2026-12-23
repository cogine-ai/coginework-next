import { z } from './schema.ts'

export const functions = ['sum', 'average', 'min', 'max'] as const
export const operators = ['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte'] as const
export const operation = { sum: '合计', average: '平均', min: '最小', max: '最大' }
export const relation = {
  eq: '等于',
  ne: '不等于',
  contains: '包含',
  gt: '大于',
  gte: '至少',
  lt: '小于',
  lte: '至多',
}
const column = z.string().trim().min(1).max(160)
export const predicate = z.strictObject({
  column,
  op: z.enum(operators),
  value: z.string().trim().max(200),
})
export type Predicate = z.infer<typeof predicate>
const metric = z
  .strictObject({
    column,
    op: z.enum(functions),
    subtract: column.optional(),
    multiply: column.optional(),
  })
  .refine((m) => !(m.subtract && m.multiply), '每项指标最多使用两列')
export const analysis = z.strictObject({
  sheet: z.string().min(1).max(100).optional(),
  groupBy: z.array(column).max(2).optional(),
  metrics: z.array(metric).max(4).optional(),
  filters: z.array(predicate).max(4).optional(),
})
export type Analysis = z.infer<typeof analysis>
export type Metric = z.infer<typeof metric>
export function expression(m: Metric) {
  return m.column + (m.subtract ? ' − ' + m.subtract : m.multiply ? ' × ' + m.multiply : '')
}
export function metricTitle(m: Metric) {
  return operation[m.op] + '（' + expression(m) + '）'
}
export function describe(a: Analysis) {
  const group = a.groupBy?.length ? '按 ' + a.groupBy.join('、') + ' 分组' : '汇总全表'
  const criteria = a.filters
    ?.map((f) => [f.column, relation[f.op], f.value || '空白'].join(' '))
    .join('，')
  return [
    a.sheet ? '工作表 ' + a.sheet : '',
    criteria,
    group,
    ['记录数', ...(a.metrics ?? []).map(metricTitle)].join('、'),
  ]
    .filter(Boolean)
    .join(' · ')
}

/** A method has no source sheet. Keep a predicate only if the author chose it. */
export type TableRecipe = Omit<Analysis, 'sheet'>
export function recipeFrom(spec: Analysis, keep: readonly number[]): TableRecipe {
  return {
    groupBy: spec.groupBy ?? [],
    metrics: spec.metrics ?? [],
    filters: (spec.filters ?? []).filter((_, i) => keep.includes(i)),
  }
}
export function recipeInput(text: string) {
  return !text.trim() || text.trim() === '/统计' || text.trim() === '/analyze'
}
export function requiredColumns(spec: TableRecipe) {
  return [
    ...new Set(
      [
        ...(spec.groupBy ?? []),
        ...(spec.metrics ?? []).flatMap((m) => [m.column, m.subtract, m.multiply]),
        ...(spec.filters ?? []).map((f) => f.column),
      ].filter((s): s is string => !!s),
    ),
  ]
}
export function bindColumns(spec: TableRecipe, columns: ReadonlyMap<string, string>): TableRecipe {
  const to = (name: string) => columns.get(name) ?? name
  return {
    groupBy: spec.groupBy?.map(to),
    metrics: spec.metrics?.map((m) => ({
      ...m,
      column: to(m.column),
      subtract: m.subtract && to(m.subtract),
      multiply: m.multiply && to(m.multiply),
    })),
    filters: spec.filters?.map((f) => ({ ...f, column: to(f.column) })),
  }
}

/** Empty input explicitly runs a saved calculation without sending the new table to a model. */
export function recipeProblem(text: string, names: string[], local: boolean, required?: string) {
  if (!recipeInput(text))
    return local
      ? '要直接复算，请留空工作要求。若要改口径，请在文件预览中点「分组统计」，或切换到对话模型。'
      : ''
  if (names.length !== 1 || !/\.(?:csv|tsv|xlsx)$/i.test(names[0]!))
    return '请添加一份 CSV、TSV 或 XLSX 表格。'
  if (required && required !== 'file' && required !== 'workbook')
    return '这份方法直接交付 Excel，请移除其他交付要求。'
  return ''
}

export type Selection = {
  join?: { source: string; key: string; match: string; mode?: 'inner' | 'left' | 'absent' }
  columns: string[]
  headers?: string[]
  filters: Predicate[]
  sheet?: string
  orderBy?: string
  order?: 'asc' | 'desc' | 'numericAsc' | 'numericDesc'
}
export type TableCheck = {
  artifactId: string
  version: number
  hash: string
  sourceId: string
  sourceName: string
  joinedId?: string
  selection: Selection
  result: 'matched' | 'different' | 'stale'
  expected: number
  actual: number
  detail: string
  attempt: number
  revision: number
}
export function describeSelection(s: Selection) {
  return [
    s.sheet && '工作表 ' + s.sheet,
    s.join &&
      '按 ' +
        s.join.key +
        ' 关联 ' +
        s.join.source +
        ' 的 ' +
        s.join.match +
        ' · ' +
        { inner: '仅匹配', left: '保留左表', absent: '仅未匹配' }[s.join.mode ?? 'inner'],
    s.filters.map((f) => f.column + ' ' + relation[f.op] + ' ' + (f.value || '空白')).join('，') ||
      '全部记录',
    s.columns
      .map((column, i) =>
        s.headers?.[i] && s.headers[i] !== column ? column + ' → ' + s.headers[i] : column,
      )
      .join('、'),
    s.orderBy
      ? '按 ' +
        s.orderBy +
        { asc: ' 升序', desc: ' 降序', numericAsc: ' 数值升序', numericDesc: ' 数值降序' }[
          s.order ?? 'asc'
        ]
      : '按来源顺序',
  ]
    .filter(Boolean)
    .join(' · ')
}
