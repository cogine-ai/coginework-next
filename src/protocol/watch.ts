import { z } from './schema.ts'
import { predicate, relation } from './analysis.ts'

const column = z.string().trim().min(1).max(160)
export const watch = z.strictObject({
  key: column,
  where: z.array(predicate).max(6),
  fields: z.array(column).max(8).optional(),
  event: z.enum(['match', 'leave']).optional(),
})
export type Watch = z.infer<typeof watch>
export type WatchPreview = {
  columns: string[]
  unique: string[]
  count: number
  matches: number
  examples: { key: string; matches: boolean; values: [string, string][] }[]
  hash: string
}
const causes = { enter: '新满足', update: '持续符合，跟踪列变化', leave: '已离开' }
export type Hit = {
  label: string
  keys: string[]
  causes?: (keyof typeof causes)[]
  count: number
  signature: string
}
export function watchLabel(rule: Watch) {
  const clause = rule.where.map((f) => f.column + relation[f.op] + '「' + f.value + '」').join(' 且 ')
  const who = '按「' + rule.key + '」区分，'
  const fields = rule.fields?.filter((k) => !rule.where.some((f) => f.column === k && f.op === 'eq'))
  const change = fields?.length ? '，或符合条件时「' + fields.join('、') + '」变化' : ''
  if (rule.event === 'leave')
    return who + (clause ? '从「' + clause + '」变为不符合或记录消失' : '记录消失') + '时执行'
  return who + (clause ? '新满足 ' + clause : '新增记录') + change + ' 时执行'
}
export function exampleLabel(record: WatchPreview['examples'][number]) {
  return (
    (record.matches ? '符合' : '不符合') +
    ' · ' +
    record.key +
    '　' +
    record.values.map(([name, v]) => name + '=' + v).join('，')
  )
}
export function watchSummary(p: WatchPreview) {
  return '当前 ' + p.count + ' 条，符合 ' + p.matches + ' 条。保存时只记下现状，不补发。'
}
export function hitLabel(hit: Hit) {
  const labels = hit.keys.map((key, i) => {
    const cause = hit.causes?.[i]
    return cause ? key + '（' + causes[cause] + '）' : key
  })
  return hit.count + ' 条 · ' + labels.join('、') + (hit.count > hit.keys.length ? ' 等' : '')
}
