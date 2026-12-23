import * as english from '../../src/protocol/tables-english.ts'
import {
  type Analysis,
  type Predicate,
  type Selection,
  type Metric,
  describe as sourceDescription,
  describeSelection as sourceSelection,
  relation,
  operation,
} from '../../src/protocol/analysis.ts'
import * as watch from '../../src/protocol/watch.ts'
import { language } from './language.ts'

// The workbook and method keep their original column names and computation.
// Localize only the explanatory text around them.
export function comparisonLabel(op: Predicate['op']) {
  return (language() === 'en' ? english.comparisons : relation)[op]
}
export function operationLabel(op: Metric['op']) {
  return (language() === 'en' ? english.operations : operation)[op]
}
export function describe(a: Analysis) {
  return language() === 'en' ? english.describe(a) : sourceDescription(a)
}
export function describeSelection(s: Selection) {
  if (language() !== 'en') return sourceSelection(s)
  const join = s.join
  return [
    s.sheet && 'Sheet ' + s.sheet,
    join &&
      'Join ' +
        join.key +
        ' to ' +
        join.source +
        '.' +
        join.match +
        ' · ' +
        { inner: 'Matches only', left: 'Keep left table', absent: 'Unmatched only' }[
          join.mode ?? 'inner'
        ],
    s.filters.map(english.condition).join(', ') || 'All records',
    s.columns
      .map((c, i) => (s.headers?.[i] && s.headers[i] !== c ? c + ' → ' + s.headers[i] : c))
      .join(', '),
    s.orderBy
      ? 'Sort by ' +
        s.orderBy +
        ' ' +
        {
          asc: 'ascending',
          desc: 'descending',
          numericAsc: 'numerically ascending',
          numericDesc: 'numerically descending',
        }[s.order ?? 'asc']
      : 'Source order',
  ]
    .filter(Boolean)
    .join(' · ')
}

export function watchLabel(rule: watch.Watch) {
  return (language() === 'en' ? english : watch).watchLabel(rule)
}
export function exampleLabel(record: watch.WatchPreview['examples'][number]) {
  return (language() === 'en' ? english : watch).exampleLabel(record)
}
export function watchSummary(p: watch.WatchPreview) {
  return (language() === 'en' ? english : watch).watchSummary(p)
}
export function hitLabel(hit: watch.Hit) {
  return (language() === 'en' ? english : watch).hitLabel(hit)
}
