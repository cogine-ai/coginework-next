import { defineTool } from '@earendil-works/pi-durable'
import { arr, obj, opt, str, oneOf, bool } from '@earendil-works/pi-schema'
import {
  renderChanges,
  type StateChange,
  type StateUpdate,
  type RecordSet,
} from '../../protocol/judgments.ts'
import type { Turn, MaterialUse, Resource } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import type { Work } from '../work.ts'
import type { Store } from '../store.ts'
import { changeIntent, predecessors, versionComparison } from '../continuation.ts'
import { readResource } from '../files/resources.ts'
import { fileReferences } from '../files/mentions.ts'
import { turnFiles } from '../../protocol/revisions.ts'
import { requireCurrent } from '../files/inputs.ts'
import { parseTable } from '../files/tables.ts'
import { acceptedTurn } from '../files/actions.ts'
import { jobFor } from './bindings.ts'
import { evidence } from './evidence.ts'

export function compareUpdates(t: Turn) {
  return (
    !!t.continueFrom &&
    !t.reviewScope &&
    !t.originals?.length &&
    !t.refreshOf &&
    !t.reversal &&
    !t.skill &&
    !t.prerequisite &&
    versionComparison(t) &&
    !!changeIntent(t)
  )
}

export function changeHint(t: Turn, db?: Store) {
  if (!compareUpdates(t)) return ''
  const history = db ? predecessors(db, t).rows : []
  const prior = priorRecord(history.at(-1))
  // A reference from the previous turn is a usable snapshot, but cannot
  // tell the agent whether a file with the same name was replaced.
  const named = turnFiles(t).length ? [] : fileReferences(t.correction?.text ?? t.text)
  const repeated = named
    .filter(
      ({ path, role }) =>
        role !== 'output' &&
        role !== 'exclude' &&
        history.some((row) =>
          row.steps.some((s) => s.status === 'done' && s.reading?.resource.path === path),
        ),
    )
    .map(({ path }) => path)
  return (
    '比较变化时，按原始依据核实两次有效状态，不沿用先前答复。' +
    (changeIntent(t) === 'replace'
      ? '整份替换要撤销旧通知的全部覆盖，旧版改过而新版没点名的也可能恢复。'
      : '补充时没点名的保留原有效值。') +
    (repeated.length
      ? '材料 ID 只能取回当时的快照。同名原件换版时，请按相对路径读取当前版 ' +
        JSON.stringify([...new Set(repeated)].slice(0, 8)) +
        '。'
      : '') +
    (prior
      ? '主机会按「' +
        prior.key +
        '」取回上轮实际分组。base 用原规则算出的分组，勿填数量。要附带原表数量只填 detailColumn，不填 valueColumn。'
      : '') +
    '用 compare_states 还原并直接展示变化。每项填原定 base，旧通知改过才填 prior，新通知点名才填 update。列全对象，包括只在旧通知出现的。每个值必须属于该对象，不能抄用相邻行。只要求现值或现在的人时用 layout=current。若只需变化清单，传 final=true。缺原件时说明缺口。\n'
  )
}

type ChangeRequest = {
  relation: StateChange['relation']
  layout: StateChange['layout']
  items: StateUpdate[]
  source?: string
  key?: string
  valueColumn?: string
  detailColumn?: string
  final?: boolean
}

const tabular = /\.(?:tsv|csv|xlsx)$/i
const logical = (s: string) => s.trim()
const show = (ids: string[]) => ids.slice(0, 16).join('、')

function priorRecord(turn?: Turn) {
  const judgments = turn?.judgments
  if (
    !turn ||
    turn.status !== 'done' ||
    turn.decisionGap ||
    !judgments ||
    judgments.missing.length ||
    judgments.gap ||
    judgments.current.rows.some((r) => r.uncertain)
  )
    return
  return judgments.current
}

// A comparison uses the stable key of the actual data, which is not
// necessarily the leftmost column. Ambiguity is a question for the agent.
function roster(db: Store, table: Resource, request: ChangeRequest, text: string, prior?: RecordSet) {
  const [head, ...rows] = parseTable(table.name, readResource(db, table))
  check(head?.length && rows.length > 0, 'no_table', '没有读到完整的原表和表头。')
  const index = (name: string) => {
    const at = head.indexOf(name)
    check(
      at >= 0 && at === head.lastIndexOf(name),
      'unknown_column',
      '请确认列名「' + name + '」在原表中唯一。',
    )
    return at
  }
  const key = request.key ?? prior?.key
  const ids = new Set(request.items.map((r) => r.id))
  const candidates = key
    ? [index(key)]
    : head.flatMap((_, at) => {
        const seen = new Set<string>()
        for (const row of rows) {
          const id = row[at]?.trim()
          if (!id || seen.has(id)) return []
          seen.add(id)
        }
        return [...ids].every((id) => seen.has(id)) ? [at] : []
      })
  check(candidates.length <= 1, 'ambiguous_key', '有多列能对应标识，请用 key 指定原表的标识列。')
  const idColumn = candidates[0] ?? 0
  const result = new Map<string, { values: string[]; detail?: string }>()
  for (const row of rows) {
    const id = row[idColumn]?.trim()
    check(
      id && !result.has(id),
      'bad_key',
      '「' + head[idColumn] + '」不是唯一标识，请用 key 指定标识列。',
    )
    result.set(id, { values: row.map((c) => c.trim()) })
  }
  const declared = request.valueColumn ? index(request.valueColumn) : undefined
  // A provider can use the key column in the value slot. Recover only
  // when all item IDs and original values independently agree with the table.
  const explicit = declared === idColumn && !request.key ? undefined : declared
  const detail = request.detailColumn ? index(request.detailColumn) : undefined
  check(
    explicit !== idColumn && detail !== idColumn && (explicit === undefined || explicit !== detail),
    'bad_column',
    '标识、原定状态和附带信息要用不同的列。',
  )
  const fields = head.flatMap((_, k) => (k !== idColumn && k !== detail ? [k] : []))
  const scores = fields.map((k) => ({
    k,
    count: request.items.filter((s) => result.get(s.id)?.values[k] === s.base).length,
  }))
  const best = scores.filter((s) => s.count > request.items.length / 2)
  const exact = best.filter((s) => s.count === request.items.length)
  if (declared === idColumn && !request.key)
    check(
      exact.length === 1,
      'wrong_key',
      '「' +
        head[idColumn] +
        '」是标识列，请放入 key。valueColumn 指定原定值列，按规则推断分组则省略。',
    )
  // Swapping every row can produce zero positional matches even though
  // all the proposed values come from one column. Bind that column before
  // validating the assignments instead of treating them as computed labels.
  const columns =
    !prior && !exact.length
      ? fields.filter((k) => {
          const values = new Set(rows.map((row) => row[k]?.trim()))
          return request.items.every((s) => values.has(s.base))
        })
      : []
  const inferred =
    exact.length === 1
      ? exact[0]!.k
      : columns.length === 1
        ? columns[0]
        : !prior && best.length === 1
          ? best[0]!.k
          : undefined
  // Classifications can depend on several cells. They aren't a number
  // requested as context. If a numeric context column was put in the
  // wrong slot, retain the state judgments and read the number separately.
  const groups = new Set(prior?.rows.map((r) => r.group))
  const numeric = (k: number) => rows.every((r) => /^[+-]?[\d,.]+(?:\.\d+)?$/u.test(r[k]?.trim() ?? ''))
  const derived = prior && ![...groups].some((g) => /^[+-]?[\d,.]+$/.test(g))
  if (derived)
    check(
      request.items.every((s) => !/^[+-]?[\d,.]+$/.test(s.base)),
      'wrong_basis',
      'base 要填原规则算出的分组（' + show([...groups]) + '），数量另用 detailColumn。',
    )
  const misplaced =
    derived &&
    explicit !== undefined &&
    numeric(explicit) &&
    text.includes(head[explicit]!) &&
    detail === undefined
  const value = misplaced ? undefined : (explicit ?? inferred)
  const named = fields.filter((k) => k !== value && text.includes(head[k]!) && numeric(k))
  const context = detail ?? (misplaced ? explicit : named.length === 1 ? named[0] : undefined)
  if (context !== undefined) for (const entry of result.values()) entry.detail = entry.values[context]
  return { rows: result, value }
}

function mentions(row: string, id: string) {
  for (let i = row.indexOf(id); i >= 0; i = row.indexOf(id, i + 1)) {
    if (
      !(/^[\w-]/.test(id) && /[\w-]/.test(row[i - 1] ?? '')) &&
      !(/[\w-]$/.test(id) && /[\w-]/.test(row[i + id.length] ?? ''))
    )
      return true
  }
  return false
}

function passages(texts: string[]) {
  return texts.flatMap((t) => t.split(/[\n\r。！？;；，]|,(?!\d{3}(?:\D|$))/u)).filter(Boolean)
}

function assignments(clauses: string[], id: string) {
  return clauses.filter((line) => mentions(line, id))
}

// Literal overrides must come from the relevant object. For a computed
// classification an ID can be grounded even if the label is not a quote.
function checkOverride(
  id: string,
  label: string,
  value: string,
  scoped: string[],
  all: string[],
  literal: boolean,
) {
  check(
    scoped.length,
    'missing_basis',
    id + ' 在' + label + '中未出现，不能沿用其他对象的值「' + value + '」。未点名则省略该项覆盖。',
  )
  if (literal || all.some((line) => mentions(line, value)))
    check(
      scoped.some((line) => mentions(line, value)),
      'wrong_basis',
      id +
        ' 的' +
        label +
        '没有「' +
        value +
        '」。请按该对象核对：' +
        scoped
          .slice(0, 3)
          .map((s) => s.slice(0, 120))
          .join('、'),
    )
}

export function compareStates(db: Store, turn: Turn, args: ChangeRequest): StateChange {
  const expected = changeIntent(turn)
  check(
    compareUpdates(turn) && expected === args.relation,
    'wrong_relation',
    '请先核对本次是整份替换还是增补，不能混用。',
  )
  const record = evidence(db, turn)
  const { coverage, materials } = record
  check(!coverage.limited, 'missing_evidence', '依据不完整，请分段核对原件或缩小范围。')
  check(!coverage.missing.length, 'missing_evidence', coverage.missing.join('\n'))
  const inputs: MaterialUse[] = coverage.sources.map(({ turnId: _, policy, ...s }) => ({
    ...s,
    policy: policy ?? 'snapshot',
  }))
  const current = inputs.filter((i) => i.policy !== 'history')
  const tables = current.map((s) => materials.get(s.resourceId)!).filter((r) => tabular.test(r.name))
  const available = args.source
    ? tables.filter((r) => [r.path, r.name, r.id].includes(args.source))
    : tables
  check(
    !(args.source || args.key || args.detailColumn || args.valueColumn || tables.length > 1) ||
      available.length === 1,
    'missing_table',
    '请先读取唯一的原表并填写 source。',
  )
  const history = predecessors(db, turn).rows
  const lastTurn = history.at(-1)
  const previousRecord = priorRecord(lastTurn)
  const prior =
    previousRecord && available[0]?.hash === previousRecord.source.hash ? previousRecord : undefined
  const base = available.length === 1 ? roster(db, available[0]!, args, turn.text, prior) : undefined
  const known = new Set<string>()
  const recent = record.requirements.filter((r) => r.round > history.length).map((r) => r.text)
  const earlier = record.requirements.filter((r) => r.round <= history.length).map((r) => r.text)
  const previouslyRead = new Set(
    history.flatMap((t) => [
      ...t.files,
      ...t.steps.flatMap((s) => (s.reading ? [s.reading.resource.id] : [])),
    ]),
  )
  const previous = coverage.sources.filter((s) => s.policy === 'history')
  const restored: string[] = []
  let budget = 1_600_000
  for (const s of coverage.sources) {
    const ref = materials.get(s.resourceId)!
    if (ref.id === available[0]?.id) continue
    check(ref.size <= budget, 'missing_evidence', '参与比较的材料过长，请缩小核对范围。')
    if (!/\.(?:txt|md|csv|tsv|jsonl?|xlsx)$/i.test(ref.name)) continue
    budget -= ref.size
    const bytes = readResource(db, ref)
    const text = tabular.test(ref.name)
      ? parseTable(ref.name, bytes)
          .map((row) => row.join('\t'))
          .join('\n')
      : bytes.toString('utf8')
    if (s.turnId === turn.id && s.policy !== 'history' && !previouslyRead.has(ref.id)) recent.push(text)
    else earlier.push(text)
    if (s.policy === 'history') restored.push(text)
  }
  const ids = new Set(args.items.map((r) => r.id))
  const before = passages(earlier),
    after = passages(recent)
  const last = lastTurn?.decisionGap ? undefined : lastTurn?.changes
  const priorValues = last?.final
    ? new Map(
        last.items.map((s) => [
          s.id,
          s.update ?? (last.relation === 'amend' ? s.prior : undefined) ?? s.base,
        ]),
      )
    : prior
      ? new Map(prior.rows.map((r) => [r.id, r.group]))
      : undefined
  const missing = [...(base?.rows ?? priorValues ?? new Map()).keys()].filter((key) => !ids.has(key))
  check(
    !missing.length,
    'missing_record',
    '请补齐原表中的 ' + show(missing) + '。状态不变也填 base，最终会自动省略。',
  )
  const items = args.items.map((item) => {
    const { id, base: initial, update } = item
    const lastValue = priorValues?.get(id)
    const prior = item.prior ?? (lastValue !== initial ? lastValue : undefined)
    check(
      [id, initial, prior, update].every(
        (v) => v === undefined || (v && v === logical(v) && !/[\n\r]/u.test(v)),
      ) && !known.has(id),
      'duplicate_record',
      '对象名须唯一，各状态不可为空或跨行。',
    )
    known.add(id)
    const original = base?.rows.get(id)
    const old = assignments(before, id)
    const next = assignments(after, id)
    check(
      base ? !!original : old.length > 0 || next.length > 0,
      'unknown_id',
      '原始依据中没有 ' + id + '，请核对标识。',
    )
    if (
      previous.length &&
      restored.some((s) => mentions(s, id)) &&
      !recent.some((s) => mentions(s, id))
    ) {
      check(
        update === undefined || update === initial,
        'invented_update',
        id + ' 只在旧版出现。整份替换时恢复原定，增补时保留旧值。',
      )
    }
    const source = base?.value === undefined ? undefined : original?.values[base.value]
    check(
      source === undefined || source === initial,
      'wrong_basis',
      id + ' 原表记录为「' + source + '」，请核对 base。',
    )
    // A literal from a neighbouring text assignment is not a base for this
    // one. Classification labels can still be computed from a table.
    if (!base && old.length && before.some((row) => mentions(row, initial)))
      checkOverride(id, '原始依据', initial, old, before, true)
    if (lastValue !== undefined)
      check(
        lastValue === (prior ?? initial),
        'wrong_basis',
        id + ' 上一轮已核对的实际值是「' + lastValue + '」，请勿沿用过期值。',
      )
    else if (prior !== undefined && (prior !== initial || (source !== undefined && old.length)))
      checkOverride(id, '此前依据', prior, old, before, source !== undefined)
    const effectiveDefault = args.relation === 'amend' ? (prior ?? initial) : initial
    if (update !== undefined && (update !== effectiveDefault || (source !== undefined && next.length)))
      checkOverride(id, '最新依据', update, next, after, source !== undefined)
    if (source !== undefined) {
      if (lastValue === undefined && old.length && !prior && old.some((row) => !mentions(row, initial)))
        check(false, 'missing_basis', id + ' 在旧材料中出现，需核对 prior。未改变则明确填写原值。')
      if (next.length && !update && next.some((row) => !mentions(row, effectiveDefault)))
        check(
          false,
          'missing_basis',
          id + ' 在新材料中出现，需核对 update。未改变则明确填写实际有效值。',
        )
    }
    return { ...item, prior, detail: original?.detail }
  })
  requireCurrent(db, inputs, turn.taskId)
  return {
    items,
    layout: args.layout,
    relation: args.relation,
    inputs,
    revision: turn.revision,
    attempt: turn.attempt,
    final:
      (!!args.final ||
        /只(?:需|要)?(?:列|报|给|展示|返回)|only (?:show|list|report)/iu.test(turn.text)) &&
      !turn.required &&
      !turn.expected?.length &&
      !turn.goal &&
      !turn.judgments &&
      !turn.requests.some((r) => !r.answer),
  }
}

export function stateTool(work: Work) {
  const text = str({ minLength: 1, maxLength: 160 })
  return defineTool({
    name: 'compare_states',
    description:
      '按对象还原前后状态。replace 整份替代，amend 增补。每个 id 的 base 是原定值，prior 和 update 只填旧、新材料实际改过的值。有底表则 source 填原表名，key 指定标识列，每行都填。若按规则分类，base 是未覆盖的原始分组，省略 valueColumn。仅当表中有原定状态列时用 valueColumn。附带数量用 detailColumn。只显示变动项，current 只列现在，pairs 列前后，groups 每个变化方向一行。无需其他工作时 final=true 直接交付。',
    parameters: obj({
      relation: oneOf(['replace', 'amend'] as const),
      items: arr(obj({ id: text, base: text, prior: opt(text), update: opt(text) }), {
        minItems: 1,
        maxItems: 256,
      }),
      layout: oneOf(['current', 'pairs', 'groups'] as const),
      source: opt(text),
      key: opt(text),
      valueColumn: opt(text),
      detailColumn: opt(text),
      final: opt(bool()),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(args, api, context) {
      const job = await jobFor(api, context)
      const turn = acceptedTurn(work, job)
      const changes = compareStates(work.db, turn, args)
      work.progress(job, (t) => {
        check(t.revision === turn.revision, 'stale', '请根据最新要求重新核对。')
        t.changes = changes
        delete t.decisionGap
      })
      return {
        control: changes.final ? { terminate: true } : undefined,
        output: [{ type: 'text' as const, text: renderChanges(changes) }],
      }
    },
  })
}
