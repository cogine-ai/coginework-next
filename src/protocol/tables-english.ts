import {
  expression,
  type operation,
  type relation,
  type Predicate,
  type Metric,
  type Analysis,
} from './analysis.ts'
import type * as watch from './watch.ts'

export const comparisons: typeof relation = {
  eq: 'equals',
  ne: 'does not equal',
  contains: 'contains',
  gt: 'greater than',
  gte: 'at least',
  lt: 'less than',
  lte: 'at most',
}
export function condition(f: Predicate) {
  return [f.column, comparisons[f.op], f.value || 'blank'].join(' ')
}

export const operations: typeof operation = {
  sum: 'Sum',
  average: 'Average',
  min: 'Minimum',
  max: 'Maximum',
}

export function metricTitle(m: Metric) {
  return operations[m.op] + '(' + expression(m) + ')'
}

export function describe(a: Analysis) {
  return [
    a.sheet && 'Sheet ' + a.sheet,
    a.filters?.map(condition).join(', '),
    a.groupBy?.length ? 'Group by ' + a.groupBy.join(', ') : 'Entire table',
    ['Row count', ...(a.metrics ?? []).map(metricTitle)].join(', '),
  ]
    .filter(Boolean)
    .join(' · ')
}

export function watchLabel(rule: watch.Watch) {
  const clause = rule.where.map(condition).join(' and ')
  const prefix = 'Track by “' + rule.key + '”. Run when '
  if (rule.event === 'leave')
    return (
      prefix + (clause ? 'a row stops matching (' + clause + ') or disappears' : 'a row disappears')
    )
  const fields = rule.fields?.filter((k) => !rule.where.some((f) => f.column === k && f.op === 'eq'))
  const change = fields?.length
    ? ' or when these fields change while matching: ' + fields.join(', ')
    : ''
  return prefix + (clause ? 'a row starts matching (' + clause + ')' : 'a row is added') + change
}
export function exampleLabel(record: watch.WatchPreview['examples'][number]) {
  return (
    (record.matches ? 'Matches' : 'No match') +
    ' · ' +
    record.key +
    ' · ' +
    record.values.map(([name, value]) => name + '=' + value).join(', ')
  )
}
export function watchSummary(p: watch.WatchPreview) {
  return (
    p.matches +
    ' of ' +
    p.count +
    ' rows match. Saving records the current state without triggering past matches.'
  )
}
export function hitLabel(hit: watch.Hit) {
  const causes = { enter: 'new match', update: 'tracked fields changed', leave: 'no longer matches' }
  const labels = hit.keys.map((key, i) => {
    const cause = hit.causes?.[i]
    return cause ? key + ' (' + causes[cause] + ')' : key
  })
  return 'Rows: ' + hit.count + ' · ' + labels.join(', ') + (hit.count > hit.keys.length ? '…' : '')
}
