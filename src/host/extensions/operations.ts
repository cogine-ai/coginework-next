import type { Connector } from '../../protocol/extensions.ts'
import type { Turn } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import { digest, stable, type Store, type Effect } from '../store.ts'
import { readResource } from '../files/resources.ts'
import type { Work, Job } from '../work.ts'
export function field(record: unknown, path: string): unknown {
  for (const part of path.split('.')) {
    if (!record || typeof record !== 'object' || !Object.hasOwn(record, part)) return
    record = (record as Record<string, unknown>)[part]
  }
  return record
}

type Scope = Pick<Effect, 'group' | 'scope' | 'target' | 'inferred' | 'lookupSource'>
export type Operation = Scope & { requires?: { name: string; scope: string; target: string } }

function value(args: Record<string, unknown>, path: string) {
  const v = field(args, path)
  check(
    (typeof v === 'string' && v.trim() && v.length <= 160 && !/[\x00-\x1f]/.test(v)) ||
      (typeof v === 'number' && Number.isSafeInteger(v)),
    'missing_fact',
    '缺少有效对象编号 ' + path,
  )
  return v
}
export function identify(
  connection: string,
  tool: string,
  keys: string[],
  values: (string | number)[],
) {
  const group = digest(stable([connection, tool, keys]))
  return {
    group,
    scope: digest(stable([group, values])),
    target: keys
      .map((k, i) => k + ' = ' + values[i])
      .join(' · ')
      .slice(0, 320),
  }
}

export const identityField = /(?:^|[_.-])(?:id|key|ref|code|number)$|(?:Id|ID|Key|Ref|Code|Number)$/
export function matchingReads(
  turn: Turn,
  config: Connector,
  connection: string,
  args: Record<string, unknown>,
) {
  const matches = Object.keys(args)
    .filter(
      (k) => identityField.test(k) && (typeof args[k] === 'string' || typeof args[k] === 'number'),
    )
    .flatMap((key) => {
      const parameters = digest(stable({ [key]: args[key] }))
      const sources = turn.sources?.filter(
        (s) =>
          s.server === config.id &&
          config.readOnly.includes(s.tool) &&
          s.origin?.parameters === parameters &&
          s.origin.connection === connection &&
          s.origin.attempt === turn.attempt &&
          s.origin.revision === turn.revision,
      )
      const source = sources?.at(-1)
      return source && sources?.every((s) => s.tool === source.tool)
        ? [{ source, key, parameters }]
        : []
    })
  return matches.length === 1 ? matches[0] : undefined
}

export function recordAt(data: unknown, key: string, expected: unknown) {
  const paths = ['', 'data.', 'result.'].filter((p) => field(data, p + key) === expected)
  return paths.length === 1 ? paths[0] : undefined
}
// Without a declaration we can separate accepted items only if a single-id
// query, its complete result, the write and its receipt agree on the id.
// Never separate a lost or ambiguous reply on guessed keys.
export function operationFor(
  db: Store,
  turn: Turn,
  config: Connector,
  connection: string,
  tool: string,
  args: Record<string, unknown>,
): Operation {
  const rule = config.operations?.find((r) => r.tool === tool)
  if (rule) {
    const scope = identify(
      connection,
      tool,
      rule.keys,
      rule.keys.map((k) => value(args, k)),
    )
    const dep = rule.requires
    if (!dep) return scope
    const other = config.operations!.find((r) => r.tool === dep.tool)!
    const required = identify(
      connection,
      dep.tool,
      other.keys,
      dep.keys.map((k) => value(args, k)),
    )
    return {
      ...scope,
      requires: { name: config.id + '/' + dep.tool, scope: required.scope, target: required.target },
    }
  }
  const match = matchingReads(turn, config, connection, args)
  if (!match) return {}
  const { source: s, key } = match
  if (s.unavailable || s.limited || s.more) return {}
  try {
    const actual = JSON.parse(
      readResource(db, s.resource)
        .toString('utf8')
        .slice(s.jsonOffset ?? 0),
    )
    if (recordAt(actual, key, args[key]) !== undefined)
      return {
        ...identify(connection, tool, [key], [value(args, key)]),
        inferred: true,
        lookupSource: s.id,
      }
  } catch {}
  return {}
}

export function prerequisite(db: Store, taskId: string, op: Operation) {
  const dep = op.requires
  if (!dep) return
  const prior = db.list(
    'effects',
    "AND json_extract(body,'$.taskId')=? AND json_extract(body,'$.name')=? AND json_extract(body,'$.scope')=? ORDER BY seq DESC LIMIT 1",
    taskId,
    dep.name,
    dep.scope,
  )[0]
  check(
    prior?.state === 'confirmed',
    'dependency',
    '需要先确认 ' + dep.name + ' · ' + dep.target + ' 已完成。',
  )
}

export function recordBlock(
  work: Work,
  job: Job,
  name: string,
  op: Operation,
  parameters: unknown,
  reason: string,
) {
  const key = op.scope ?? name
  const fingerprint = digest(stable([name, parameters, reason]))
  work.progress(job, (t) => {
    const blocks = (t.blocked ??= [])
    const previous = blocks.find((b) => b.key === key)
    const count =
      previous?.fingerprint === fingerprint &&
      previous.revision === t.revision &&
      previous.steps + 1 === t.steps.length
        ? previous.count + 1
        : 1
    const detail = [name, op.target, '未发送，' + reason].filter(Boolean).join(' · ')
    t.blocked = [
      ...blocks.filter((b) => b.key !== key),
      { name, key, fingerprint, revision: t.revision, detail, steps: t.steps.length, count },
    ]
    if (count >= 3) t.synthesis = { reason: 'blocked', batches: count, reads: 0 }
  })
}
export function clearBlock(turn: Turn, name: string, op: Operation) {
  if (turn.blocked)
    turn.blocked = turn.blocked.filter((b) => b.key !== (op.scope ?? name) && b.key !== name)
}
