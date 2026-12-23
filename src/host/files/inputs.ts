import type { Resource, Turn, MaterialUse } from '../../protocol/views.ts'
import { correctionText, turnFiles } from '../../protocol/revisions.ts'
import { digest, type Store } from '../store.ts'
import { readResource, sourceBytes } from './resources.ts'
import { parseTable } from './tables.ts'
import { WorkError, check } from '../errors.ts'
import { mentions } from './mentions.ts'

export function attachmentHeading(ref: Resource, index: number) {
  return (
    '附件 ' +
    (index + 1) +
    '：' +
    (ref.path ?? ref.name) +
    '（' +
    ref.size +
    ' 字节，版本 ' +
    ref.hash.slice(0, 10) +
    '）'
  )
}

export function pinned(turn: Turn, ref: Resource) {
  if (!ref.rootId || (turn.schedule && turn.files.includes(ref.id))) return true
  const text = turn.text + '\n' + correctionText(turn)
  return (
    turnFiles(turn).includes(ref.id) &&
    /(?:按|使用|以|就用|只用|基于).{0,12}(?:附件|附上|快照|历史版|这版)|(?:附件|快照).{0,10}(?:为准|这版|固定|版本)|\b(?:as attached|snapshot|pinned|use the attachment)\b/iu.test(
      text,
    ) &&
    !/(?:目录|路径|磁盘).{0,8}(?:最新|实时|现行)|\blatest\b/iu.test(text)
  )
}

export function materialUse(ref: Resource, policy: MaterialUse['policy']): MaterialUse {
  return { resourceId: ref.id, name: ref.path ?? ref.name, hash: ref.hash, policy }
}

export function openedFiles(db: Store, turn: Turn) {
  const all = new Map<string, Resource>()
  const add = (r: Resource) => {
    const id = r.rootId && r.path && !pinned(turn, r) ? JSON.stringify([r.rootId, r.path]) : r.id
    all.set(id, r)
  }
  for (const id of turnFiles(turn)) add(db.require('resources', id))
  for (const file of turn.mounted ?? []) add(file)
  for (const step of turn.steps) if (step.status === 'done' && step.reading) add(step.reading.resource)
  for (const d of turn.delegations ?? [])
    if (d.state === 'done' && d.attempt === turn.attempt && d.revision === turn.revision)
      for (const r of d.sources) add(r)
  return [...all.values()]
}

// Only a unique, stable first-column key can narrow a table dependency. Check
// the header and the whole selected rows again, including duplicate keys.
function selection(rows: string[][], keys: string[]) {
  const wanted = new Set(keys)
  const values = rows.slice(1).filter((r) => wanted.has(r[0]!))
  if (
    !rows.length ||
    values.length !== wanted.size ||
    new Set(values.map((r) => r[0])).size !== wanted.size
  )
    return
  return JSON.stringify([rows[0], ...values])
}

export type RowUse = { source: string; keys: string[] }
export function usedInputs(db: Store, turn: Turn, scope?: RowUse[], approved?: Resource[]) {
  if (approved) return approved.map((f) => materialUse(f, 'snapshot'))
  const attached = new Set(turnFiles(turn))
  const inputs = openedFiles(db, turn)
  for (const { resource, limited } of turn.guides ?? [])
    if (!limited && !inputs.some((r) => r.rootId === resource.rootId && r.path === resource.path))
      inputs.push(resource)
  const all = inputs.filter(
    (r) =>
      (r.rootId || attached.has(r.id)) &&
      !turn.originals?.some(
        (o) =>
          o.source?.id === r.id ||
          (r.rootId &&
            (o.rootId ?? o.source?.rootId) === r.rootId &&
            (o.path ?? o.source?.path) === r.path),
      ),
  )
  const text = turn.text + '\n' + correctionText(turn)
  for (const use of scope ?? [])
    check(
      all.filter((r) => r.id === use.source || r.path === use.source || r.name === use.source)
        .length === 1,
      'unknown_source',
      '用到的表格须来自已读材料。同名时用材料 ID。',
    )
  const result = all.map((r) => {
    const use = materialUse(r, pinned(turn, r) ? 'snapshot' : 'current')
    if (use.policy !== 'current' || !/\.(?:xlsx|csv|tsv)$/i.test(r.name)) return use
    const reads = turn.steps.flatMap((s) =>
      s.status === 'done' && s.reading?.resource.id === r.id ? [s.reading.point] : [],
    )
    const sheets = [...new Set(reads.map((p) => p.sheet))]
    if (sheets.length > 1 || r.size > 1_000_000) return use
    use.sheet = sheets[0]
    const keys = scope?.filter((u) => [r.name, r.id, r.path].includes(u.source)).flatMap((u) => u.keys)
    // A row hint may narrow a look-up, never an aggregate over the table.
    // A later addition can change the answer even when all cited rows match.
    if (
      (!keys?.length && !turn.originals?.length) ||
      /(?:汇总|所有|全[表部]|平均|合计|最[高低大小]|统计|每[个项行]|\b(?:total|every|all|average|sum|min|max)\b)/iu.test(
        text,
      )
    )
      return use
    let rows: string[][]
    try {
      rows = parseTable(r.name, readResource(db, r), use.sheet)
    } catch {
      return use
    }
    const cited = rows
      .slice(1)
      .map((row) => row[0]!)
      .filter(
        (k) =>
          k &&
          k.length >= 2 &&
          k.length <= 100 &&
          (mentions(text, k) || reads.some((p) => p.query === k)),
      )
    const picked = [...new Set([...(keys ?? []), ...cited])]
    if (picked.length && picked.length <= 100 && selection(rows, picked)) use.keys = picked
    else if (keys?.length && !selection(rows, keys))
      throw new WorkError('invalid_key', '引用行需用首列中唯一的原值，无法确定时省略 rows 并核对整表。')
    return use
  })
  return result.length ? result : undefined
}

export function changesTo(db: Store, inputs?: MaterialUse[], taskId?: string) {
  const changed: string[] = []
  const task = taskId ? db.get('tasks', taskId) : undefined
  for (const use of inputs ?? []) {
    if (use.policy !== 'current') continue
    const ref = db.get('resources', use.resourceId)
    if (
      !ref?.rootId ||
      !ref.path ||
      ref.hash !== use.hash ||
      (task && !task.roots.includes(ref.rootId))
    ) {
      changed.push(use.name + ' 已断开')
      continue
    }
    try {
      const bytes = sourceBytes(db, ref.rootId, ref.path)
      if (digest(bytes) === use.hash) continue
      if (use.keys && bytes.length <= 1_000_000) {
        const before = selection(parseTable(ref.name, readResource(db, ref), use.sheet), use.keys)
        const after = selection(parseTable(ref.name, bytes, use.sheet), use.keys)
        if (before && before === after) continue
      }
      changed.push(use.name + (use.keys ? '（' + use.keys.join('、') + '）' : '') + ' 已换版')
    } catch {
      changed.push(use.name + ' 不可用')
    }
  }
  return changed
}

export function requireCurrent(db: Store, inputs: MaterialUse[] | undefined, taskId: string) {
  const changes = changesTo(db, inputs, taskId)
  check(
    !changes.length,
    'source_changed',
    '依据有变化，未写入。' + changes.slice(0, 4).join('、') + '。请按路径重读并重新生成，再核对差异。',
  )
}
