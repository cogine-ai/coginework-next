import { obj, str, opt, int, oneOf } from '@earendil-works/pi-schema'
import { field } from './operations.ts'
import { check } from '../errors.ts'
import { readResource } from '../files/resources.ts'
import type { Store } from '../store.ts'
import type { Turn } from '../../protocol/views.ts'

const path = str({ maxLength: 160, minLength: 1 })
export const expandSpec = obj({
  read: path,
  rows: path,
  field: path,
  argument: path,
  limit: opt(int({ minimum: 1, maximum: 6 })),
  where: opt(
    obj({ field: path, op: oneOf(['eq', 'gte', 'lte'] as const), value: str({ maxLength: 160 }) }),
  ),
})
type Expansion = {
  read: string
  rows: string
  field: string
  argument: string
  limit?: number
  where?: { field: string; op: string; value: string }
}
export function expandReads(db: Store, t: Turn, connection: string, from: Expansion) {
  // Use only an immutable result of the latest named read in this revision.
  const source = t.sources?.findLast((s) => s.origin?.connection === connection && s.tool === from.read)
  check(
    source?.origin?.parameters &&
      source.origin.revision === t.revision &&
      source.origin.attempt === t.attempt &&
      !source.limited &&
      !source.more,
    'missing_fact',
    '先读取完整列表再展开。',
  )
  const rows = field(
    JSON.parse(
      readResource(db, source.resource)
        .toString()
        .slice(source.jsonOffset ?? 0),
    ),
    from.rows,
  )
  check(
    Array.isArray(rows) && rows.length <= 5000,
    'missing_fact',
    '找不到列表或列表太大，请分批查询。',
  )
  const filtered = rows.filter((r) => {
    if (!from.where) return true
    const { field: key, op, value } = from.where
    const actual = field(r, key)
    if (op === 'eq')
      return ['number', 'boolean', 'string'].includes(typeof actual) && String(actual) === value
    check(
      typeof actual === 'number' && value.trim() && Number.isFinite(Number(value)),
      'missing_fact',
      '筛选需要数值字段。',
    )
    return op === 'gte' ? actual >= Number(value) : actual <= Number(value)
  })
  const queries = filtered.slice(0, from.limit ?? 6).map((row) => {
    const key = field(row, from.field)
    check(
      (typeof key === 'string' && key.length && key.length <= 160) ||
        (typeof key === 'number' && Number.isSafeInteger(key)),
      'missing_fact',
      '找不到稳定编号。',
    )
    return JSON.stringify({ [from.argument]: key })
  })
  return {
    queries,
    header:
      '来源 ' +
      from.read +
      ' · 匹配 ' +
      filtered.length +
      ' 项，本批取前 ' +
      queries.length +
      ' 项。\n',
  }
}
