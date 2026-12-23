import type { Connector, WriteOperand } from '../../protocol/extensions.ts'
import type { Turn, Observation } from '../../protocol/views.ts'
import { classify } from '../../protocol/outcome.ts'
import { field, identityField, matchingReads, recordAt } from './operations.ts'
import { receiptsFor } from './effects.ts'
import { readResource } from '../files/resources.ts'
import { check, WorkError } from '../errors.ts'
import { digest, stable, type Store, type Effect } from '../store.ts'

// Select on query identity, never on revision or eligibility. Otherwise an
// old passing result can shadow a newer rejection for the very same object.
export function queryKeys(args: Record<string, unknown>, config?: Connector) {
  const out: Record<string, string> = Object.create(null)
  for (const [key, value] of Object.entries(args).slice(0, 32)) {
    if (identityField.test(key) && key.length <= 160 && ['number', 'string'].includes(typeof value))
      out[key] = digest(stable(value))
  }
  // Store digests of declared identities, never the raw request or a
  // mutable eligibility/version value as a way to search past a newer read.
  for (const rule of config?.operations ?? [])
    for (const key of rule.keys) {
      const v = field(args, key)
      if (typeof v === 'string' || typeof v === 'number') out[key] = digest(stable(v))
    }
  return out
}
function scalar(value: unknown, label: string) {
  check(
    typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      (typeof value === 'string' && value.length > 0 && value.length <= 160),
    'missing_fact',
    '无法核对字段 ' + label + '，请重新查询。',
  )
  return value
}

const revisionName = /^(?:(?:if|base|expected|current)[_-]?)?(?:revision|rev|version|etag)$/i
// Replacing a rejected attempt requires the same purpose, including inputs
// not mentioned by a connector's postconditions. Drop only a checked version.
function purpose(args: Record<string, unknown>, revisions: Set<string>) {
  return digest(stable(Object.fromEntries(Object.entries(args).filter(([key]) => !revisions.has(key)))))
}
// Infer only a flat, conditional update whose identity, version and every
// changed scalar can be verified with the same, complete single-object read.
// No inference about opaque actions, transformations, or business eligibility.
function conditionalUpdate(
  db: Store,
  t: Turn,
  c: Connector,
  connection: string,
  tool: string,
  args: Record<string, unknown>,
) {
  const inputKeys = Object.keys(args)
  const revisions = inputKeys.filter((k) => revisionName.test(k))
  if (revisions.length !== 1 || inputKeys.length < 3 || inputKeys.length > 12) return
  const match = matchingReads(t, c, connection, args)
  if (!match) return
  const { key, source, parameters } = match
  const previous = db.list(
    'effects',
    "AND parent=? AND json_extract(body,'$.name')=?",
    t.id,
    c.id + '/' + tool,
  )
  const used = previous.some((e) => e.checkedSources?.includes(source.id))
  const refresh = '请先重新查询 ' + source.tool + ' 的最新版本，核对条件后再决定。'
  check(!used, 'stale_fact', refresh)
  if (source.more || source.limited || source.unavailable) {
    check(!previous.some((e) => e.expected?.parameters === parameters), 'missing_fact', refresh)
    return
  }
  let data: unknown
  try {
    data = JSON.parse(
      readResource(db, source.resource)
        .toString('utf8')
        .slice(source.jsonOffset ?? 0),
    )
  } catch {
    return
  }
  const prefix = recordAt(data, key, args[key])
  if (prefix === undefined) {
    check(!previous.some((e) => e.expected?.parameters === parameters), 'missing_fact', refresh)
    return
  }
  const record = prefix ? field(data, prefix.slice(0, -1)) : data
  if (!record || typeof record !== 'object' || Array.isArray(record)) return
  const keys = Object.keys(record)
  const rev = revisions[0]!
  const column = (arg: string, strip: RegExp) => {
    if (keys.includes(arg)) return arg
    const k = arg.replace(strip, '').toLowerCase()
    const matching = keys.filter((other) => other.toLowerCase() === k)
    return matching.length === 1 ? matching[0] : undefined
  }
  const version = column(rev, /^(if|base|expected|current)[_-]?/i)
  const observed = version && field(record, version)
  if (!version || !(typeof observed === 'number' || typeof observed === 'string')) return
  const fields = [{ field: prefix + key, hash: digest(stable(args[key])), label: key }]
  const lines = [version + ' = ' + observed]
  for (const arg of inputKeys.sort()) {
    if (arg === key || arg === rev) continue
    const name = column(arg, /^(?:new|next|target)[_-]?/i)
    if (
      !name ||
      fields.some((f) => f.field === prefix + name) ||
      name === version ||
      name.includes('.')
    )
      return
    const current = field(record, name),
      next = args[arg]
    if (
      !['string', 'number', 'boolean'].includes(typeof next) ||
      (current !== null && typeof current !== typeof next) ||
      String(next).length > 160 ||
      String(current).length > 160
    )
      return
    fields.push({ field: prefix + name, hash: digest(stable(next)), label: name })
    lines.push(name + ' · ' + JSON.stringify(current) + ' → ' + JSON.stringify(next))
  }
  check(
    observed === args[rev],
    'stale_fact',
    '当前 ' + version + ' 为 ' + observed + '，请重新核对后再提交。',
  )
  const expected: NonNullable<Effect['expected']> = {
    connection,
    tool: source.tool,
    parameters,
    version: source.version,
    fields,
    intent: purpose(args, new Set([rev])),
    identity: { key, hash: fields[0]!.hash },
  }
  return { lines, checkedSources: [source.id], expected, targets: [key + ' = ' + args[key]] }
}

// Evaluate host-defined comparisons against immutable reads. Model-generated
// arguments can select a row but cannot supply or change the observed facts.
export function checkWrite(
  db: Store,
  turn: Turn,
  config: Connector,
  connection: string,
  name: string,
  args: Record<string, unknown>,
) {
  const rules = config.checks?.filter((r) => r.tool === name)
  if (!rules?.length) {
    const inferred = conditionalUpdate(db, turn, config, connection, name, args)
    if (!inferred) {
      // A missing, malformed or ambiguous later read must not turn a
      // previously checked conflict into an unrestricted write.
      const rejected = db.list(
        'effects',
        "AND parent=? AND state='rejected' AND json_extract(body,'$.name')=?",
        turn.id,
        config.id + '/' + name,
      )
      for (const effect of rejected) {
        const guard = effect.expected
        if (!guard?.identity || guard.connection !== connection || effect.revision !== turn.revision)
          continue
        const { key, hash } = guard.identity
        if (Object.hasOwn(args, key) && digest(stable(args[key])) !== hash) continue
        throw new WorkError(
          'missing_fact',
          '上次提交未生效。请先重新查询 ' + guard.tool + '，核对对象、版本和要修改的字段后再决定。',
        )
      }
    }
    return inferred ?? { lines: [] }
  }
  const checkedSources: string[] = []
  const targets = new Set<string>()
  const used = new Set(
    db.list('effects', 'AND parent=?', turn.id).flatMap((e) => e.checkedSources ?? []),
  )
  let expected: Effect['expected']
  const data = new Map<string, unknown>()
  const chosen = new Map<string, Observation>()
  function read(tool: string) {
    if (data.has(tool)) return data.get(tool)
    const keys: { paths: string[]; hash: string }[] = []
    const declared = config.operations?.find((o) => o.tool === name)?.keys ?? []
    for (const r of rules ?? []) {
      if (r.op !== 'eq' || 'after' in r) continue
      for (const [fact, param] of [
        [r.left, r.right],
        [r.right, r.left],
      ] as const) {
        if (!('read' in fact) || fact.read !== tool || fact.select || !('argument' in param)) continue
        if (!identityField.test(fact.field) && !declared.includes(param.argument)) continue
        const value = scalar(field(args, param.argument), param.argument)
        keys.push({ paths: [param.argument, fact.field], hash: digest(stable(value)) })
        targets.add(param.argument + ' = ' + value)
      }
    }
    const source = turn.sources?.findLast(
      (s) =>
        s.server === config.id &&
        s.tool === tool &&
        keys.every(({ paths, hash }) =>
          paths.every((key) => !s.origin?.keys?.[key] || s.origin.keys[key] === hash),
        ),
    )
    check(
      source &&
        source.origin?.connection === connection &&
        source.origin.attempt === turn.attempt &&
        source.origin.revision === turn.revision &&
        !source.unavailable &&
        !source.limited &&
        !source.more,
      'missing_fact',
      '缺少本次要求下的完整依据。请先调用 ' + config.id + '/' + tool + ' 再决定。',
    )
    check(
      !used.has(source.id),
      'stale_fact',
      '这份依据已用于上次提交。请重新查询 ' + config.id + '/' + tool + '，按最新结果核对。',
    )
    chosen.set(tool, source)
    checkedSources.push(source.id)
    const text = readResource(db, source.resource).toString('utf8')
    try {
      data.set(tool, JSON.parse(text.slice(source.jsonOffset ?? 0)))
    } catch {
      throw new WorkError('missing_fact', tool + ' 没有提供可核对的 JSON 数据。')
    }
    return data.get(tool)
  }
  function value(side: WriteOperand) {
    if ('argument' in side) return scalar(field(args, side.argument), side.argument)
    if ('value' in side) return side.value
    let record = read(side.read)
    const select = side.select
    if (select) {
      const rows = field(record, select.rows)
      const key = scalar(field(args, select.argument), select.argument)
      const matches = Array.isArray(rows) ? rows.filter((row) => field(row, select.key) === key) : []
      check(
        matches.length === 1,
        'missing_fact',
        '无法在 ' + side.read + ' 中唯一定位 ' + select.key + '=' + key + '，请查回对应记录。',
      )
      targets.add(select.argument + ' = ' + key)
      record = matches[0]
    }
    return scalar(field(record, side.field), side.read + '.' + side.field)
  }
  const lines: string[] = []
  // Keep connector-defined labels, units and observed values verbatim. Only
  // the comparison itself is host text.
  const englishLines: string[] = []
  for (const rule of rules) {
    if ('after' in rule) {
      const tool = rule.left.read
      read(tool)
      const source = chosen.get(tool)
      check(source?.origin?.parameters, 'missing_fact', '请先用 ' + tool + ' 查回当前状态。')
      expected ??= {
        connection,
        tool,
        parameters: source.origin.parameters,
        version: source.version,
        fields: [],
      }
      const before = field(read(tool), rule.left.field)
      const after = value(rule.right)
      if (
        before !== after &&
        (before === null || ['string', 'boolean', 'number'].includes(typeof before)) &&
        String(before).length <= 160 &&
        String(after).length <= 160
      ) {
        const line = rule.label + ' · ' + JSON.stringify(before) + ' → ' + JSON.stringify(after)
        lines.push(line)
        englishLines.push(line)
      }
      expected.fields.push({
        field: rule.left.field,
        hash: digest(stable(after)),
        label: rule.label,
      })
      continue
    }
    const left = value(rule.left),
      right = value(rule.right)
    const unit = rule.unit ? ' ' + rule.unit : ''
    const line =
      rule.label +
      ' ' +
      left +
      unit +
      '，要求' +
      { eq: '等于', gte: '至少', lte: '至多' }[rule.op] +
      ' ' +
      right +
      unit
    if (rule.op === 'eq') check(left === right, 'unmet', line)
    else {
      check(
        typeof left === 'number' && typeof right === 'number',
        'missing_fact',
        rule.label + ' 需要数值。',
      )
      check(
        rule.op === 'gte' ? left >= right : left <= right,
        'unmet',
        line + '，' + (rule.op === 'gte' ? '差 ' : '超出 ') + Math.abs(right - left) + unit,
      )
    }
    lines.push(line)
    englishLines.push(
      rule.label +
        ' ' +
        left +
        unit +
        ', requires ' +
        { eq: 'exactly', gte: 'at least', lte: 'at most' }[rule.op] +
        ' ' +
        right +
        unit,
    )
  }
  if (expected) {
    const versions = new Set<string>()
    const declared = config.operations?.find((o) => o.tool === name)?.keys
    for (const r of rules) {
      if (r.op !== 'eq' || 'after' in r) continue
      for (const [arg, observation] of [
        [r.left, r.right],
        [r.right, r.left],
      ] as const) {
        if (!('argument' in arg) || !('read' in observation)) continue
        if (revisionName.test(arg.argument) && !declared?.includes(arg.argument))
          versions.add(arg.argument)
        if (
          declared?.length === 1 &&
          declared[0] === arg.argument &&
          !arg.argument.includes('.') &&
          observation.read === expected.tool &&
          expected.fields.some((f) => f.field === observation.field)
        ) {
          expected.identity = { key: arg.argument, hash: digest(stable(field(args, arg.argument))) }
        }
      }
    }
    expected.intent = purpose(args, versions)
  }
  return { lines, englishLines, expected, checkedSources, targets: [...targets] }
}

// Only the exact original query, against the same server and tool definition
// after dispatch, is eligible. Matching state is not proof of who created it.
export function recordReadback(
  db: Store,
  turn: Turn,
  source: Observation,
  text: string,
  reconnectedEffect?: string,
) {
  const origin = source.origin
  if (!origin || !origin.parameters || source.unavailable || source.limited || source.more) return
  if (origin.attempt !== turn.attempt || origin.revision !== turn.revision) return
  const pending = db.list(
    'effects',
    "AND json_extract(body,'$.taskId')=? AND ((parent=? AND state='unknown') OR state='queued')",
    turn.taskId,
    turn.id,
  )
  for (const effect of pending) {
    const plan = effect.expected
    if (
      !plan ||
      (reconnectedEffect && effect.id !== reconnectedEffect) ||
      !effect.readback ||
      effect.manual ||
      (effect.turnId === turn.id &&
        (effect.attempt !== origin.attempt || effect.revision !== origin.revision)) ||
      (!reconnectedEffect &&
        (plan.connection !== origin.connection || source.version !== plan.version)) ||
      plan.tool !== source.tool ||
      plan.parameters !== origin.parameters
    )
      continue
    let data: unknown
    try {
      data = JSON.parse(text.slice(source.jsonOffset ?? 0))
    } catch {
      continue
    }
    const actual = plan.fields.map((r) => field(data, r.field))
    if (actual.some((v) => v === undefined)) continue
    const matched = plan.fields.every((r, i) => digest(stable(actual[i])) === r.hash)
    effect.readback = {
      ...effect.readback,
      sourceId: source.id,
      status: matched ? 'matched' : 'different',
    }
    if (matched && effect.received) effect.state = 'confirmed'
    effect.updated = Date.now()
    db.put('effects', effect, effect.turnId, effect.state)
    if (effect.turnId !== turn.id) {
      const prev = db.require('turns', effect.turnId)
      prev.actions = receiptsFor(db, prev)
      prev.outcome = classify(prev, db.require('tasks', turn.taskId), !!prev.verified)
      db.turn(prev)
    }
    if (effect.state === 'queued')
      return '已收件，仍在排队。本次查回没有证实完成。不要重投，继续其他工作。'
    return (
      (matched ? '操作后查询与预期相符。' : '操作后查询与预期不符，需人工核对。') +
      (effect.received
        ? '已收到服务回执。'
        : '原操作仍无确定回执。查回的值只能说明当前状态，无法证明变化源于本次提交。请在答复中明确这一点，避免声称操作已成功，勿重新提交。')
    )
  }
}
