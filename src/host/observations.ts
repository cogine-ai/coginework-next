import { basename, extname } from 'node:path'
import { watchLabel, type Watch, type WatchPreview, type Hit } from '../protocol/watch.ts'
import { check, WorkError } from './errors.ts'
import { columnIndex, testColumn } from './files/analysis.ts'
import { parseTable } from './files/tables.ts'
import { stash } from './files/resources.ts'
import { delimited } from './files/select.ts'
import { digest, type Store } from './store.ts'
import type { Schedule } from '../protocol/views.ts'

type Pairs = [string, string][]
type Held = [key: string, version: string, turnId?: string]
// Only compact keys and tracked values participate in the monitor. Never
// put the full file or per-record state into the public home snapshot.
export type Observation = {
  id: string
  columns: string[]
  baseline: Pairs
  held: Held[]
  candidate?: { hash: string; events: Pairs }
}
function records(bytes: Uint8Array, known: string[] | undefined, rule?: Watch) {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  check(
    Array.isArray(value) && value.length <= 20000,
    'bad_watch',
    'JSON 需要一组扁平记录，最多两万条。',
  )
  if (!value.length && known) return [known]
  const columns = new Set<string>()
  for (const item of value) {
    check(
      item && typeof item === 'object' && !Array.isArray(item),
      'bad_watch',
      'JSON 数组中每一项都应为对象。',
    )
    if (rule)
      for (const field of [rule.key, ...rule.where.map((f) => f.column), ...(rule.fields ?? [])]) {
        check(
          Object.hasOwn(item, field) && item[field] !== null,
          'bad_watch',
          '本次 JSON 中部分记录缺少「' + field + '」，已保留上次观测。',
        )
      }
    for (const [column, v] of Object.entries(item)) {
      check(
        (v === null || ['string', 'number', 'boolean'].includes(typeof v)) &&
          (typeof v !== 'number' || (Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER)),
        'bad_watch',
        '只支持普通字段。长编号请用字符串。',
      )
      columns.add(column)
    }
  }
  check(
    columns.size <= 180 && columns.size * value.length <= 1500000,
    'bad_watch',
    '字段过多，请选择较小的观测文件。',
  )
  const names = [...columns]
  return [
    names,
    ...value.map((item) =>
      names.map((name) => (Object.hasOwn(item, name) ? String(item[name] ?? '') : '')),
    ),
  ]
}
function table(path: string, bytes: Uint8Array, known?: string[], rule?: Watch) {
  check(
    /\.(?:csv|tsv|json|xlsx)$/iu.test(path) && bytes.length <= 5000000,
    'bad_watch',
    '请选择不超过 5 MB 的 CSV、TSV、JSON 数组或 XLSX 表格。',
  )
  const [columns, ...rows] = /\.json$/iu.test(path)
    ? records(bytes, known, rule)
    : parseTable(path, bytes, undefined, true)
  check(
    columns?.length &&
      columns.every((k) => k.length <= 160 && k.trim() === k && k && !/[\r\n\0]/.test(k)) &&
      new Set(columns).size === columns.length,
    'bad_watch',
    '需要不重名、不留空的表头。',
  )
  return { columns, rows }
}
function scan(path: string, bytes: Uint8Array, rule?: Watch, known?: string[], examples = false) {
  const { columns, rows } = table(path, bytes, known, rule)
  const preview: WatchPreview = {
    columns,
    unique: [],
    count: rows.length,
    matches: 0,
    examples: [],
    hash: digest(bytes),
  }
  const selected = new Map<string, string[]>(),
    marks = new Map<string, string>()
  if (!rule) {
    if (rows.length)
      preview.unique = columns.filter((_, i) => {
        const values = new Set<string>()
        return rows.every((row) => {
          const key = row[i]
          if (!valid(key) || values.has(key)) return false
          values.add(key)
          return true
        })
      })
    return { preview, marks, selected, columns }
  }
  const index = columnIndex(columns, rule.key)
  const fields = rule.fields ?? []
  check(
    new Set(fields).size === fields.length &&
      !fields.includes(rule.key) &&
      !(rule.event === 'leave' && fields.length),
    'bad_watch',
    '跟踪列不能重复或使用编号列，离开条件时无需跟踪列。',
  )
  const tracked = fields.map((k) => columnIndex(columns, k))
  const tests = rule.where.map((f) => testColumn(f, columns, true))
  const checks = [...new Set([...rule.where.map((f) => f.column), ...fields])].map((k) =>
    columnIndex(columns, k),
  )
  const ids = new Set<string>()
  for (const [i, row] of rows.entries()) {
    const key = row[index]
    check(
      valid(key) && !ids.has(key),
      'bad_watch',
      '第 ' + (i + 2) + ' 行「' + rule.key + '」为空、重复或过长，无法区分各条记录。',
    )
    ids.add(key)
    // Validate every numeric comparison, even when another predicate fails.
    const matches = tests.map((test) => test(row, i + 2)).every(Boolean)
    if (matches) {
      selected.set(key, row)
      marks.set(key, fields.length ? digest(JSON.stringify(tracked.map((j) => row[j] ?? ''))) : '+')
    }
    if (examples && !preview.examples.some((e) => e.matches === matches)) {
      preview.examples.push({
        key,
        matches,
        values: checks.slice(0, 8).map((j) => [columns[j]!, String(row[j] ?? '').slice(0, 90)]),
      })
    }
  }
  preview.matches = marks.size
  return { preview, marks, selected, columns }
}
function valid(key: string | undefined): key is string {
  return !!key && key.length <= 120 && key.trim() === key && !/[\0\r\n]/.test(key)
}
function read(...args: Parameters<typeof scan>) {
  try {
    return scan(...args)
  } catch (error) {
    if (error instanceof WorkError && error.code === 'bad_watch') throw error
    throw new WorkError(
      'bad_watch',
      error instanceof WorkError ? error.message : '观测文件暂时无法解析，请核对格式和字段。',
      422,
    )
  }
}
export function previewWatch(path: string, bytes: Uint8Array, rule?: Watch) {
  return read(path, bytes, rule, undefined, true).preview
}
export function startWatch(db: Store, id: string, path: string, bytes: Uint8Array, rule: Watch) {
  const { columns, marks } = read(path, bytes, rule)
  db.put('observations', { id, columns, baseline: [...marks], held: [] })
}
export function admitWatch(
  db: Store,
  id: string,
  path: string,
  bytes: Uint8Array,
  rule: Watch,
  manual: boolean,
) {
  const state = db.get('observations', id)
  check(state, 'bad_watch', '缺少有效样本，请重新确认监控条件。')
  const { columns, selected, marks, preview } = read(path, bytes, rule, state.columns)
  const before = new Map(state.baseline),
    held = new Map(state.held.map((entry) => [entry[0], entry]))
  const leave = rule.event === 'leave'
  const events: Pairs = []
  const blocked: Held[] = []
  const next = new Map(marks)
  for (const [key, version] of leave ? before : marks) {
    if (leave ? marks.has(key) : before.get(key) === version) continue
    const pending = held.get(key)
    if (!manual && pending?.[1] === version) blocked.push(pending)
    else events.push([key, version])
    // Hold back just this transition. Other records can leave or re-enter
    // while a different subject's action is awaiting its receipt.
    if (before.has(key)) next.set(key, before.get(key)!)
    else next.delete(key)
  }
  state.baseline = [...next]
  state.held = blocked
  state.columns = columns
  if (!events.length) {
    check(!manual, 'no_hits', '目前没有新命中的对象。')
    delete state.candidate
    db.put('observations', state)
    return null
  }
  const keys = events.map(([key]) => key)
  const listed = keys.slice(0, 8)
  const hit: Hit = {
    label: watchLabel(rule),
    keys: listed,
    causes: listed.map((key) => (leave ? 'leave' : before.has(key) ? 'update' : 'enter')),
    count: keys.length,
    signature: digest(JSON.stringify([...events].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))),
  }
  const rows = leave
    ? [[rule.key], ...keys.map((key) => [key])]
    : [columns, ...keys.map((key) => selected.get(key)!)]
  const name = (leave ? '离开-' : '命中-') + basename(path, extname(path)).slice(0, 95) + '.csv'
  const ref = stash(db, name, Buffer.from(delimited(name, rows)))
  if (!db.get('resources', ref.id)) db.put('resources', ref)
  state.candidate = { hash: preview.hash, events }
  db.put('observations', state)
  return { files: [ref.id], hit }
}

// The most recent occurrence owns the active candidate. A retry of an older
// task can settle only keys still held for that exact turn. Never restore an
// old snapshot over intervening observations, even if the bytes match again.
export function settleWatch(db: Store, row: Schedule, turnId: string, done: boolean) {
  const state = db.get('observations', row.id)
  if (!state || !row.source?.watch) return false
  const last = row.last
  const candidate =
    last?.turnId === turnId && !last.superseded && last.hash === state.candidate?.hash
      ? state.candidate
      : undefined
  if (candidate) delete state.candidate
  if (done) {
    const events = candidate?.events ?? state.held.filter(([, , owner]) => owner === turnId)
    if (!events.length) return false
    const baseline = new Map(state.baseline)
    for (const [key, version] of events) {
      if (row.source.watch.event === 'leave') baseline.delete(key)
      else baseline.set(key, version)
    }
    state.baseline = [...baseline]
    state.held = state.held.filter(([, , owner]) => owner !== turnId)
  } else {
    if (!candidate) return false
    for (const [key, version] of candidate.events) state.held.push([key, version, turnId])
  }
  db.put('observations', state)
  return true
}
