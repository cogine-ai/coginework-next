import { digest, key, type Store } from '../store.ts'
import type { Request, Resource, Task, Turn } from '../../protocol/views.ts'
import { turnFiles, correctionsOf } from '../../protocol/revisions.ts'
import { check } from '../errors.ts'
import { fileReferences, mentions } from './mentions.ts'
import { sourceBytes } from './resources.ts'
import { pinned } from './inputs.ts'

type Location = NonNullable<Turn['locations']>[number]

// Remember identity, not a mutable "last file". Never carry an open edit
// across a fork, a disconnected directory, a cancelled choice or a plan.
export function rememberLocations(db: Store, task: Task, turn: Turn) {
  delete turn.locations
  if (
    !task.roots.length ||
    turn.schedule ||
    turn.methodTrial ||
    turn.reversal ||
    turn.refreshOf ||
    turn.reviewScope ||
    task.legacy ||
    task.parent ||
    turn.model === 'workbench'
  )
    return
  const recent = db.list(
    'turns',
    "AND parent=? AND id<>? AND state IN ('done','failed','stopped') ORDER BY seq DESC LIMIT 8",
    task.id,
    turn.id,
  )
  const found = new Map<string, Location>()
  function keep(file: Resource | undefined, original?: true) {
    if (!file?.rootId || !file.path || !task.roots.includes(file.rootId)) return
    const id = JSON.stringify([file.rootId, file.path])
    if (!found.has(id))
      found.set(id, { rootId: file.rootId, path: file.path, previous: file.id, original })
  }
  // An explicit user's selection or a registered proposal is stronger than
  // a file an agent happened to inspect. Keep the last *group* together.
  const last = recent.find((t) => t.originals?.some((o) => o.path || o.source?.path))
  if (last && !last.legacy && !last.schedule && last.status !== 'stopped') {
    for (const o of last.originals ?? []) {
      if (o.stage === 'accepted' || o.stage === 'cancelled' || (!o.requested && !o.installed)) continue
      keep(o.source, true)
    }
  }
  const previous = recent[0]
  if (previous && !previous.legacy && !previous.schedule && previous.status !== 'stopped') {
    for (const s of previous.steps.slice(-12).reverse())
      if (s.status === 'done' && found.size < 10) keep(s.reading?.resource)
    for (const id of turnFiles(previous).slice(0, 6)) if (found.size < 10) keep(db.get('resources', id))
  }
  if (found.size) turn.locations = [...found.values()]
}

export function locationHint(turn: Turn) {
  if (!turn.locations?.length || turn.originalId || turnFiles(turn).length) return ''
  const paths = turn.locations.map((f) => f.path)
  return (
    '上次的目录路径（仅供定位）' +
    JSON.stringify(paths) +
    '。需要现值用 read_material 按路径重读。旧材料编号和同名成果不是现场。比较历史版本才传 snapshot=true。\n'
  )
}

export function belongsToEdit(turn: Turn, ref: Pick<Resource, 'path' | 'rootId'>) {
  return (
    !!ref.path &&
    !!ref.rootId &&
    !!turn.originals?.some(
      (o) => o.path === ref.path && (!o.rootId || o.rootId === ref.rootId) && o.requested,
    )
  )
}

// Resource IDs and attachment numbers remain stable. Only follow a live
// directory reference when current values are requested. A comparison can
// open both the original snapshot (snapshot=true) and the current path.
export function wantsCurrent(t: Turn) {
  const text = [
    t.text,
    ...correctionsOf(t)
      .filter((c) => c.state !== 'missed')
      .map((c) => c.text),
  ].join('\n')
  if (
    /(?:就按|只按|仍按|只看|仅看|基于).{0,10}(?:旧版|旧值|原先|历史|快照|上次)|(?:不要|无需|别).{0,5}(?:重读|更新|再读)|\b(?:snapshot only|keep the old|do not refresh)\b/iu.test(
      text,
    )
  )
    return false
  return /最新|换版|刚.{0,9}(?:改|换|调|加|更新)|更新[后了过]|重读|重新(?:查|看|读|核对)|(?:当前|现在|现有)(?:的)?(?:文件|目录|内容|数据|值|版)|\b(?:latest|updated|current|refresh|reread|re-read)\b/iu.test(
    text,
  )
}
export function followLive(t: Turn, file: Resource) {
  if (!file.rootId || !file.path || pinned(t, file) || t.originalId === file.id) return false
  if (belongsToEdit(t, file)) return true
  return (
    wantsCurrent(t) &&
    (!!t.locations?.some((p) => p.rootId === file.rootId && p.path === file.path) ||
      turnFiles(t).includes(file.id))
  )
}

// Ask before the first model call. Responding binds a path for a proposal.
// No contents or permissions are transferred in an answer.
export function chooseLocation(
  db: Store,
  options: Pick<Location, 'path' | 'rootId'>[],
  turn: Turn,
): Request {
  const choices = options.map(({ path, rootId }, i) => ({
    label: i + 1 + ' · ' + db.require('roots', rootId).name + ' / ' + path,
    rootId,
    path,
  }))
  return {
    id: key(),
    kind: 'question',
    revision: turn.revision,
    originalSelection: choices,
    title: '要接着改哪份原件？',
    detail: '选择后会重读当前文件并生成改稿。应用前还可以查看差异。',
    options: [...choices.map((c) => c.label), '取消运行'],
  }
}
export function selectedLocation(task: Task, request: Request, answer: string) {
  if (answer === '取消运行') return
  const choice = request.originalSelection?.find(
    (c, i) => c.label === answer || String(i + 1) === answer.trim(),
  )
  check(
    choice && task.roots.includes(choice.rootId),
    'invalid_original',
    '请从当前工作目录选择一份原件，或取消运行。',
  )
  return choice
}

// Recheck only an unambiguous request for current directory data, not
// arbitrary earlier files. Limit speculative reads even on a large root.
export function liveGap(db: Store, t: Turn) {
  if (
    !t.locations?.length ||
    t.originals?.length ||
    t.reversal ||
    t.required ||
    turnFiles(t).length ||
    t.schedule ||
    !wantsCurrent(t)
  )
    return
  const request = t.correction?.text || t.text
  const named = t.locations.filter((f) => mentions(request, f.path))
  const scope = named.length ? named : fileReferences(request).length ? [] : t.locations
  if (scope.length !== 1) return
  const { rootId, path, previous } = scope[0]!
  const steps = t.steps
    .slice(t.revisedAfterStep ?? 0)
    .filter((s) => s.status === 'done' && s.reading?.resource.rootId)
  const read = steps.findLast(
    (s) => s.reading?.resource.rootId === rootId && s.reading.resource.path === path,
  )?.reading?.resource
  if (!read && steps.length && !named.length) return
  const last = read ?? db.get('resources', previous)
  if (!last || last.size > 512 * 1024 || !db.require('tasks', t.taskId).roots.includes(rootId)) return
  try {
    const current = digest(sourceBytes(db, rootId, path, 512 * 1024))
    if (read?.hash === current) return
    if (!read && current === last.hash) return
    return '目录中的 ' + path + ' 已换版，还没有读到当前内容。'
  } catch {
    return '尚未核实 ' + path + ' 的当前版本，请检查工作目录。'
  }
}
