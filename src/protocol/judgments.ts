import type { MaterialUse } from './views.ts'
import { yuan } from './money.ts'

export const comparators = ['>=', '>', '<=', '<', '=', '!='] as const
export type Threshold = {
  column: string
  op: (typeof comparators)[number]
  value: string
  yes: string
  no: string
  exceptions?: { id: string; group: string; reason?: string }[]
}
export type Judgment = { id: string; group: string; reason: string; uncertain?: string }
export type RecordRow = Judgment & { line: number; cents?: number }
export type RecordSet = {
  source: MaterialUse
  basis?: MaterialUse
  key: string
  total?: string
  rule?: Threshold
  heading?: string
  rows: RecordRow[]
}
export type Judgments = {
  revision: number
  attempt: number
  current: RecordSet
  previous?: RecordSet
  priorTurn?: string
  missing: string[]
  comparison: boolean
  gap?: string
}

export function summarize(set: RecordSet) {
  const groups = new Map<string, { count: number; cents: number }>()
  let cents = 0
  for (const row of set.rows) {
    const g = groups.get(row.group) ?? { count: 0, cents: 0 }
    g.count++
    g.cents += row.cents ?? 0
    groups.set(row.group, g)
    cents += row.cents ?? 0
  }
  return { groups: [...groups].map(([group, v]) => ({ group, ...v })), cents }
}

// Both directions, including joins and departures. Neither headlines nor
// change counts can be supplied independently by the model.
export function differences(previous: RecordSet, current: RecordSet) {
  const before = new Map(previous.rows.map((r) => [r.id, r.group]))
  const after = new Map(current.rows.map((r) => [r.id, r.group]))
  return [...new Set([...before.keys(), ...after.keys()])].flatMap((id) => {
    const from = before.get(id),
      to = after.get(id)
    return from === to ? [] : [{ id, from, to }]
  })
}
function literal(s: string) {
  return s.replace(/[\r\n]+/g, ' ').replace(/[\\|*_\x60[\]<>~]/g, '\\$&')
}
function counts(set: RecordSet) {
  const { groups, cents } = summarize(set)
  const total = (value: number) =>
    set.total ? ' · ' + literal(set.total) + ' ' + yuan(value / 100) : ''
  return (
    groups.map((g) => literal(g.group) + ' ' + g.count + total(g.cents)).join('，') +
    '，共 ' +
    set.rows.length +
    ' 项' +
    total(cents)
  )
}
export function renderJudgments(list: Judgments) {
  const { current, previous, missing } = list
  const parts: string[] = []
  if (current.heading) parts.push(literal(current.heading))
  const partial = missing.length > 0 || current.rows.some((r) => r.uncertain)
  if (current.rows.length) {
    parts.push('**' + (partial ? '暂列' : '本次') + '**　' + counts(current))
    const value = current.total ? ' ' + literal(current.total) + ' |' : ''
    const table = [
      '| ' + literal(current.key) + ' | 分组 |' + value + ' 理由 | 来源行 |',
      '| --- | --- |' + (value ? ' ---: |' : '') + ' --- | ---: |',
    ]
    for (const r of current.rows) {
      const reason =
        literal(r.reason) + (r.uncertain ? '（待核实 · ' + literal(r.uncertain) + '）' : '')
      table.push(
        '| ' +
          literal(r.id) +
          ' | ' +
          literal(r.group) +
          ' |' +
          (current.total ? ' ' + yuan(r.cents! / 100) + ' |' : '') +
          ' ' +
          reason +
          ' | ' +
          r.line +
          ' |',
      )
    }
    parts.push(table.join('\n'))
  }
  if (previous && !partial && !list.gap) {
    const changes = differences(previous, current)
    parts.push('**上次**　' + counts(previous))
    parts.push(
      '**分组变化 ' +
        changes.length +
        ' 项**' +
        (changes.length
          ? '\n' +
            changes
              .map(
                (c) =>
                  '- ' +
                  literal(c.id) +
                  '　' +
                  (c.from ? literal(c.from) : '新增') +
                  ' → ' +
                  (c.to ? literal(c.to) : '移除'),
              )
              .join('\n')
          : ''),
    )
  }
  if (missing.length) parts.push('尚缺 ' + missing.length + ' 项　' + missing.map(literal).join('、'))
  if (list.gap) parts.push('待核实　' + literal(list.gap))
  const cite = (m: MaterialUse) =>
    literal(m.name) + (m.sheet ? ' / ' + literal(m.sheet) : '') + ' · ' + m.hash.slice(0, 10)
  const refs = [cite(current.source)]
  if (current.basis) refs.push(cite(current.basis))
  if (previous?.basis) refs.push('旧依据 ' + cite(previous.basis))
  if (previous && previous.source.hash !== current.source.hash)
    refs.push('旧表 ' + cite(previous.source))
  parts.push('依据　' + refs.join('，'))
  return parts.join('\n\n')
}

/** Relative to the unmodified source. Omission in a replacement is
 * deliberately different from omission in an amendment. */
export type StateUpdate = { id: string; base: string; prior?: string; update?: string }
export type StateChange = {
  revision: number
  attempt: number
  relation: 'replace' | 'amend'
  layout: 'current' | 'pairs' | 'groups'
  items: (StateUpdate & { detail?: string })[]
  inputs: MaterialUse[]
  final: boolean
}

export function changedItems(change: Pick<StateChange, 'relation' | 'items'>) {
  return change.items.flatMap(({ id, base, prior, update, detail }) => {
    const from = prior ?? base
    const to = update ?? (change.relation === 'amend' ? from : base)
    return from === to ? [] : [{ id, from, to, detail }]
  })
}

export function renderChanges(change: StateChange) {
  const rows = changedItems(change)
  if (!rows.length) return '没有变化。'
  const groups = new Map<string, string[]>()
  for (const { id, from, to, detail } of rows) {
    const key = literal(from) + ' → ' + literal(to)
    const parts = groups.get(key) ?? []
    parts.push(literal(id) + (detail ? '（' + literal(detail) + '）' : ''))
    groups.set(key, parts)
  }
  if (change.layout === 'groups')
    return [...groups].map(([key, list]) => key + '　' + list.join('、')).join('\n')
  return rows
    .map(
      ({ id, from, to, detail }) =>
        literal(id) +
        '　' +
        (change.layout === 'pairs' ? literal(from) + ' → ' : '') +
        literal(to) +
        (detail ? '（' + literal(detail) + '）' : ''),
    )
    .join('\n')
}
