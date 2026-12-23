import { compareUpdates } from './changes.ts'
import { renderChanges } from '../../protocol/judgments.ts'
import type { Turn, MaterialUse, Resource } from '../../protocol/views.ts'
import type { Judgment, Judgments, RecordSet, Threshold } from '../../protocol/judgments.ts'
import { renderJudgments } from '../../protocol/judgments.ts'
import { parseCents, amountLimit } from '../../protocol/money.ts'
import { correctionText, turnFiles } from '../../protocol/revisions.ts'
import { check } from '../errors.ts'
import { type Store, stable } from '../store.ts'
import { predecessors, versionComparison } from '../continuation.ts'
import { evidence } from './evidence.ts'
import { changesTo, materialUse } from '../files/inputs.ts'
import { readResource } from '../files/resources.ts'
import { parseTable } from '../files/tables.ts'

const table = /\.(csv|tsv|xlsx)$/i
export function decisionIntent(turn: Turn) {
  const text = turn.text + '\n' + correctionText(turn)
  if (
    turn.skill ||
    turn.originals?.length ||
    /(?:不要|无需|不用)(?:再|做|进行)?(?:分类|分组|归类|比较|对比|重判)/u.test(text)
  )
    return false
  return (
    /判[定别]|重判|分[类档级]|归类|入组|分到|每.{0,4}一组|分成.{1,8}组|逐(?:项|条|件|行).{0,20}(?:判断|理由|是否|结论|判|评[分估])|哪些.{0,10}(?:符合|通过|入选|不符合|达标)|互斥|classif(?:y|ication)|categorize|per[- ](?:row|item)|eligibility|qualif(?:y|ies)|re-evaluate/iu.test(
      text,
    ) ||
    (/分组|两组|名单|清单|分布|[各每]组|group(s|ed)?\b/iu.test(text) &&
      /规则|约定|阈值|例外|依据|理由|按.{0,12}版|分开列|分别列|条件|分成|变化|变动|例外|criteria|rules?|threshold|reason/iu.test(
        text,
      ))
  )
}
export function wantsRecords(db: Store, turn: Turn) {
  if (turn.skill || turn.originals?.length) return false
  return (
    decisionIntent(turn) ||
    (versionComparison(turn) && predecessors(db, turn).rows.some((r) => r.judgments))
  )
}
export function recordInstructions(db: Store, t: Turn) {
  if (!wantsRecords(db, t)) return ''
  const prior = versionComparison(t)
    ? predecessors(db, t).rows.findLast(
        (r) => r.judgments && !r.decisionGap && !r.judgments.missing.length && !r.judgments.gap,
      )?.judgments?.current
    : undefined
  const baseline = prior
    ? '上次逐项判定由主机直接取回对比。不要填写任何 previous 字段。此轮只提交现行判断。' +
      (prior.rule ? '若仍为单列规则，继续用 rule，核对本轮的阈值与每条例外，不要继承上次例外。' : '') +
      '\n'
    : ''
  return (
    baseline +
    '整表逐项判断时，已知文件名直接以相对路径 read_material，读取后可用 record_decisions。一个阈值加例外用 rule，其他语义判断用 items。主机会按 ID 复算互斥分组、数量、总额和所有方向的变化，直接展示最终清单，不要另写一份统计。只交付这张清单时用 final=true 结束。heading 只填用户指定的回复首行原文，不填表头。项目约定省略 basis，若只有文件名则先读相关规则。比较时可沿用上次记录，不要用历史答复当证据。\n'
  )
}

export function tableRead(db: Store, t: Turn) {
  return (
    turnFiles(t).some((id) => table.test(db.get('resources', id)?.name ?? '')) ||
    t.steps.some((s) => s.status === 'done' && s.reading && table.test(s.reading.resource.name)) ||
    (versionComparison(t) && predecessors(db, t).rows.some((p) => p.judgments))
  )
}

export type RecordRequest = {
  source: string
  key?: string
  sheet?: string
  basis?: string
  heading?: string
  total?: string
  rule?: Threshold
  items?: Judgment[]
  previousRule?: Threshold
  previousBasis?: string
  previousSource?: string
}

function pick(list: Resource[], name: string, label: string) {
  // Accept the exact versioned label shown by the host. Never strip an
  // unrecognized suffix and silently switch to a different revision.
  const matches = list.filter(
    (f) =>
      f.path === name ||
      f.name === name ||
      f.id === name ||
      [f.name, f.path].some((label) => label && name === label + ' · ' + f.hash.slice(0, 10)),
  )
  check(
    matches.length === 1,
    'unknown_source',
    label +
      '需要唯一的已读材料。请按路径读取，或传已读材料 ID。' +
      (label === '判定依据' ? '项目约定可以省略 basis。' : ''),
  )
  return matches[0]!
}

function uniqueColumn(header: string[], name: string) {
  const at = header.indexOf(name)
  check(
    name.trim() && at >= 0 && header.lastIndexOf(name) === at,
    'column',
    '请指定唯一的原始列名，未找到或有重复列 ' + name,
  )
  return at
}
function decide(rule: Threshold, ids: Set<string>, header: string[]) {
  const col = uniqueColumn(header, rule.column)
  const overrides = new Map((rule.exceptions ?? []).map((e) => [e.id, e]))
  check(
    overrides.size === (rule.exceptions?.length ?? 0) &&
      [...overrides.keys()].every((id) => ids.has(id)),
    'exceptions',
    '例外清单有重复或不在表中的 ID。请核对原表。',
  )
  check(
    rule.yes.trim() && rule.no.trim() && rule.yes.trim() !== rule.no.trim(),
    'labels',
    '请给出两个不同的分组。',
  )
  const symbols = { '>=': '≥', '<=': '≤', '=': '=', '!=': '≠', '>': '>', '<': '<' }
  return (id: string, cells: string[]): Judgment => {
    const override = overrides.get(id)
    if (override) {
      check(override.group.trim(), 'empty_group', '请列明例外组别。')
      return {
        id,
        group: override.group.trim(),
        reason: override.reason?.trim() || '按 ' + id + ' 的明确例外',
      }
    }
    const value = cells[col]?.trim()
    const expected = rule.value.trim()
    const a = parseCents(value),
      b = parseCents(expected)
    const numeric =
      a !== undefined && b !== undefined && Number.isSafeInteger(a) && Number.isSafeInteger(b)
    if (!value || (!numeric && !['=', '!='].includes(rule.op)))
      return { id, group: '待核实', reason: rule.column + ' 缺少可比较的值', uncertain: '请核对原表' }
    const equal = numeric ? a === b : value === expected
    const pass =
      rule.op === '='
        ? equal
        : rule.op === '!='
          ? !equal
          : rule.op === '>'
            ? a! > b!
            : rule.op === '>='
              ? a! >= b!
              : rule.op === '<'
                ? a! < b!
                : a! <= b!
    return {
      id,
      group: (pass ? rule.yes : rule.no).trim(),
      reason:
        rule.column +
        ' ' +
        value +
        '，' +
        (pass ? '满足' : '不满足') +
        ' ' +
        symbols[rule.op] +
        ' ' +
        expected,
    }
  }
}
function resolveSet(
  db: Store,
  meta: Omit<RecordSet, 'rows'>,
  items: Judgment[] | undefined,
  carry?: RecordSet,
) {
  const resource = db.require('resources', meta.source.resourceId)
  check(
    table.test(resource.name) && resource.hash === meta.source.hash,
    'wrong_source',
    '请使用本轮已读取的 CSV、TSV 或 XLSX。',
  )
  const [header, ...all] = parseTable(resource.name, readResource(db, resource), meta.source.sheet)
  check(
    header && all.length && all.length <= 500,
    'table_size',
    '逐项清单一次处理 1 至 500 行，较大的汇总可使用表格分析。',
  )
  const key = meta.key || header[0]!
  const col = uniqueColumn(header, key)
  const total = meta.total ? uniqueColumn(header, meta.total) : undefined
  const ids = all.map((row) => row[col]?.trim() ?? '')
  check(
    ids.every((x) => x && x.length <= 160) && new Set(ids).size === ids.length,
    'non_unique',
    '原表有重复、过长或空的标识，请先确定唯一 ID 列。',
  )
  const valid = new Set(ids)
  const evaluate = meta.rule ? decide(meta.rule, valid, header) : undefined
  const answers = new Map<string, Judgment>()
  if (!evaluate) {
    if (
      carry &&
      !carry.rule &&
      carry.source.resourceId === resource.id &&
      carry.key === key &&
      carry.basis?.resourceId === meta.basis?.resourceId &&
      carry.source.sheet === meta.source.sheet
    )
      for (const row of carry.rows) answers.set(row.id, row)
    const patch = new Set<string>()
    for (const r of items ?? []) {
      check(
        valid.has(r.id) && !patch.has(r.id),
        'duplicate_decision',
        'ID ' + r.id + ' 重复或不在原表。每项只能有一条判定。',
      )
      check(r.reason.trim() && r.group.trim(), 'empty_decision', r.id + ' 需要分组和简要理由。')
      patch.add(r.id)
      answers.set(r.id, r)
    }
  }
  const rows: RecordSet['rows'] = []
  const missing: string[] = []
  let amount = 0
  for (const [i, id] of ids.entries()) {
    const cells = all[i]!
    const r = evaluate ? evaluate(id, cells) : answers.get(id)
    if (!r) {
      missing.push(id)
      continue
    }
    let cents: number | undefined
    if (total !== undefined) {
      cents = parseCents(cells[total])
      check(
        cents !== undefined &&
          Number.isSafeInteger(cents) &&
          (amount += Math.abs(cents)) <= amountLimit,
        'amount',
        '第 ' + (i + 2) + ' 行金额无效或累计过大，请核对原表。',
      )
    }
    rows.push({
      id,
      group: r.group.trim(),
      reason: r.reason.trim(),
      uncertain: r.uncertain?.trim() || undefined,
      line: i + 2,
      cents,
    })
  }
  const set: RecordSet = { ...meta, key, rows }
  check(JSON.stringify(set).length < 132000, 'large_result', '逐项说明过长，请缩短理由或拆分。')
  return { set, missing }
}

function sameTarget(a: Resource, b: Resource) {
  return a.rootId === b.rootId && (a.path ?? a.name) === (b.path ?? b.name)
}
function original(db: Store, use: MaterialUse) {
  const ref = db.require('resources', use.resourceId)
  check(ref.hash === use.hash, 'source_changed', '找不到对应版本的原件。')
  return ref
}
function rebuild(db: Store, set: RecordSet) {
  const { rows, ...meta } = set
  return resolveSet(db, meta, rows)
}

export function recordDecisions(
  db: Store,
  t: Turn,
  a: RecordRequest,
  omitOptionalHeading = false,
): Judgments {
  const compare = versionComparison(t) || !!a.previousRule || !!a.previousBasis || !!a.previousSource
  const e = evidence(db, t)
  const sources = [...e.materials.values()]
  const uses = new Map(e.coverage.sources.map((s) => [s.resourceId, s.policy]))
  const usage = (file: Resource) => materialUse(file, uses.get(file.id) ?? 'snapshot')
  const active = sources.filter((r) => uses.get(r.id) !== 'history')
  const attachment = turnFiles(t)[Number(a.source) - 1]
  const src = pick(active, attachment ?? a.source, '原表')
  const guides = active.filter(
    (r) => r.name === 'AGENTS.md' && (!src.rootId || r.rootId === src.rootId),
  )
  const basis = a.basis
    ? pick(active, a.basis, '判定依据')
    : guides.length === 1
      ? guides[0]
      : undefined
  if (basis && t.guides?.some((g) => g.limited && g.resource.id === basis.id)) {
    check(
      t.steps.some((s) => s.status === 'done' && s.reading?.resource.id === basis.id),
      'unread_basis',
      '项目约定较长，当前只提供了文件名。请先用 read_material 按路径读取 AGENTS.md 的相关段落。',
    )
  }
  check(!basis || basis.id !== src.id, 'same_basis', '规则和原表是同一份时，请省略 basis。')
  check(
    Boolean(a.rule) !== Boolean(a.items),
    'ambiguous_rule',
    '请只用 rule 或 items 其中一种方式提交判定。',
  )
  let heading = a.heading
  if (heading) {
    const request = [t.text, correctionText(t)].join('\n')
    const materials = [request]
    if (basis && basis.size < 500000) materials.push(readResource(db, basis).toString())
    const grounded = !/[\r\n]/.test(heading) && materials.some((s) => s.includes(a.heading!))
    // An unsolicited caption is presentation, not evidence. Discard it
    // without forcing the model to re-submit every valid row.
    if (
      !grounded &&
      omitOptionalHeading &&
      !/(?:首行|第一行|标题|抬头|开头|开篇|置顶|照录|逐字|原样引用|\b(?:first line|heading|title|start with)\b)/iu.test(
        request,
      )
    ) {
      heading = undefined
    }
    check(
      !heading || grounded,
      'heading',
      'heading 是答复开头，不能填表格标题。请逐字照录本轮规则或用户要求中的那一行，无法确认时省略。',
    )
  }
  const source = { ...usage(src), sheet: a.sheet }
  const prior = t.judgments?.revision === t.revision ? t.judgments.current : undefined
  const { set: current, missing } = resolveSet(
    db,
    {
      source,
      basis: basis ? usage(basis) : undefined,
      key: a.key ?? '',
      heading,
      total: a.total,
      rule: a.rule,
    },
    a.items,
    prior,
  )
  const list: Judgments = {
    attempt: t.attempt,
    revision: t.revision,
    current,
    missing,
    comparison: compare,
  }
  if (compare) {
    const prior = predecessors(db, t).rows.findLast((row) => {
      const p = row.judgments
      return (
        row.status === 'done' &&
        p &&
        !row.decisionGap &&
        !p.missing.length &&
        !p.gap &&
        sameTarget(original(db, p.current.source), src)
      )
    })
    const old = prior?.judgments?.current
    // The requested previous edition has a verified record, which takes
    // precedence over the model's reconstruction of it. The previous*
    // parameters are only for a first comparison with no recorded baseline.
    if (old) {
      if (old.basis && !basis) list.gap = '当前没有读到上次判定所用的规则文件，请先核对新依据。'
      const restored = rebuild(db, old)
      check(
        !restored.missing.length && stable(restored.set.rows) === stable(old.rows),
        'old_changed',
        '上一版逐项记录和依据不一致，需重新核对。',
      )
      list.previous = old
      list.priorTurn = prior!.id
    } else if (a.previousRule) {
      const past = (ref: Resource) =>
        sources.find((r) => r.id !== ref.id && sameTarget(r, ref) && uses.get(r.id) === 'history')
      const pastFile = a.previousSource ? pick(sources, a.previousSource, '旧表') : (past(src) ?? src)
      const pastBasis = a.previousBasis
        ? pick(sources, a.previousBasis, '旧规则')
        : basis
          ? past(basis)
          : undefined
      if (pastFile.id !== src.id || (pastBasis && pastBasis.id !== basis?.id)) {
        list.previous = resolveSet(
          db,
          {
            source: { ...usage(pastFile), sheet: a.sheet },
            basis: pastBasis ? usage(pastBasis) : undefined,
            key: current.key,
            total: a.total,
            rule: a.previousRule,
          },
          undefined,
        ).set
      }
    }
    if (!list.previous)
      list.gap = '需要上一版规则和原表，才能逐项核对变化。请补充旧版原件或从上次判定继续。'
  }
  requireInputs(db, t, list)
  return list
}
function requireInputs(db: Store, t: Turn, list: Judgments) {
  const uses = [list.current.source, ...(list.current.basis ? [list.current.basis] : [])]
  const changes = changesTo(db, uses, t.taskId)
  check(!changes.length, 'stale_judgment', changes.join('、') + '，请重新读取后按最新依据判定。')
}

export function decisionGap(db: Store, t: Turn, review = false): string | undefined {
  if (t.changes && t.changes.revision === t.revision && t.changes.attempt === t.attempt) {
    const changes = changesTo(db, t.changes.inputs, t.taskId)
    if (changes.length) return changes.join('、') + '，需要按最新原件重算。'
    return
  }
  const list = t.judgments
  if (!list || list.revision !== t.revision || list.attempt !== t.attempt) {
    if (compareUpdates(t)) return '还没有核对替换或补充前后的完整变化。'
    if (wantsRecords(db, t) && tableRead(db, t))
      return '缺少与原表逐项对应的分组记录，不能核对数量和全部变化。'
    if (
      review &&
      versionComparison(t) &&
      /(?:上|前)一?版|新旧|两版|旧版|previous version/iu.test(t.text)
    ) {
      const files = [...evidence(db, t).materials.values()]
      const pair = files.some((f, i) =>
        files.slice(i + 1).some((g) => f.hash !== g.hash && sameTarget(f, g)),
      )
      // Two unrelated materials (for example, one list and one guide) are
      // not two versions. Separately named inputs must identify a pair.
      const specified = files.filter(
        (f) =>
          t.text.includes(f.path ?? f.name) ||
          /(?:旧|前|原|新)[版稿]|(?:old|new|before|after)|v\d+/iu.test(f.name),
      )
      if (!pair && new Set(specified.map((f) => f.hash)).size < 2)
        return '缺少可比的两个版本，请补充原始依据。'
    }
    return
  }
  if (list.gap) return list.gap
  if (list.missing.length) return '待补判 ' + list.missing.slice(0, 12).join('、')
  const uncertain = [...list.current.rows, ...(list.previous?.rows ?? [])].filter((r) => r.uncertain)
  if (uncertain.length)
    return (
      '尚待核实 ' +
      uncertain
        .slice(0, 12)
        .map((r) => r.id)
        .join('、')
    )
  try {
    requireInputs(db, t, list)
    if ((list.comparison || versionComparison(t)) && !list.previous) return '缺少上一版逐项结果。'
    for (const set of [list.current, list.previous]) {
      if (!set) continue
      if (set.basis) readResource(db, original(db, set.basis))
      const { set: copy, missing } = rebuild(db, set)
      if (missing.length || stable(copy.rows) !== stable(set.rows))
        return '逐项判定和原始数据不一致，请核对。'
    }
    if (list.priorTurn) {
      const prior = predecessors(db, t).rows.find((r) => r.id === list.priorTurn)
      if (!prior?.judgments || stable(prior.judgments.current) !== stable(list.previous))
        return '上一版记录已变动，无法核准变化。'
    }
  } catch (error) {
    return error instanceof Error ? error.message : '无法复算逐项记录。'
  }
}
export function decisionReply(t: Turn) {
  if (t.changes?.final && t.changes.revision === t.revision && t.changes.attempt === t.attempt)
    return renderChanges(t.changes)
  if (!t.judgments || t.judgments.revision !== t.revision || t.judgments.attempt !== t.attempt) return
  return renderJudgments(t.judgments)
}
