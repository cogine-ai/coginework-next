import type { Annotation, Artifact, Request, Turn } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import { digest, stable, type Store } from '../store.ts'
import type { Work, Job } from '../work.ts'

export type HumanFact = {
  origin: 'decision' | 'annotation'
  key: string
  name: string
  text: string
  context: {
    changedSinceQuestion?: string[]
    versionsAtQuestion?: string[]
    round?: number
    revision?: number
    field?: number
    selected?: boolean
    anchor?: string
    version?: number
    current?: number
  }
}

// Older structured answers interleaved model-written captions and human values.
// Only recover the values if every caption is identifiable.
function originalValues(q: Request) {
  if (q.responses) return q.responses
  if (!q.answer) return []
  if (!q.fields?.length || !q.answer.startsWith('1. ' + q.fields[0]!.prompt + '\n')) return [[q.answer]]
  let rest = q.answer
  const rows: string[][] = []
  for (const [i, field] of q.fields.entries()) {
    const caption = i + 1 + '. ' + field.prompt + '\n'
    if (!rest.startsWith(caption)) return []
    rest = rest.slice(caption.length)
    const next = q.fields[i + 1]
    const end = next ? rest.indexOf('\n\n' + (i + 2) + '. ' + next.prompt + '\n') : rest.length
    if (end < 0) return []
    rows.push([rest.slice(0, end)])
    rest = rest.slice(end + 2)
  }
  return rows
}

export function decisions(t: Turn, round?: number): HumanFact[] {
  return t.requests.flatMap((q, index) => {
    if (
      q.kind !== 'question' ||
      !q.answer ||
      q.selection ||
      q.methodSelection ||
      q.originalSelection ||
      q.handoff ||
      q.windowRevision ||
      q.verification ||
      q.program
    )
      return []
    return originalValues(q).flatMap((values, i) =>
      values.map((text, j) => ({
        origin: 'decision' as const,
        key: 'answer:' + q.id + ':' + i + ':' + j,
        name:
          '用户答复 ' +
          (round ? '第 ' + round + ' 轮 · ' : '') +
          '问题 ' +
          (index + 1) +
          (q.fields ? ' · 第 ' + (i + 1) + ' 项' : ''),
        text,
        context: {
          round,
          revision: q.revision,
          field: i + 1,
          ...(i + j === 0 && q.basis
            ? {
                changedSinceQuestion: q.basis.changed,
                versionsAtQuestion: [
                  ...q.basis.materials.map((m) => m.name + '@' + m.hash.slice(0, 10)),
                  ...q.basis.editions.map((e) => e.name + ' v' + e.version),
                ].slice(-8),
              }
            : {}),
          selected: q.fields?.[i]?.choices.includes(text),
        },
      })),
    )
  })
}

export const noteStamp = (a: Artifact) => digest(stable([a.version, a.notes]))
export function annotations(a: Artifact, includeResolved = false) {
  return a.notes
    .filter((n) => includeResolved || !n.resolved)
    .sort(
      (x, y) =>
        Number(!!x.resolved) - Number(!!y.resolved) ||
        Number(y.version === a.version) - Number(x.version === a.version) ||
        y.version - x.version ||
        x.created - y.created,
    )
}
export function annotationFacts(a: Artifact): HumanFact[] {
  return annotations(a).map((n) => ({
    origin: 'annotation',
    key: 'note:' + n.id,
    name: '用户批注 · ' + a.name + ' 第 ' + n.version + ' 版',
    text: n.text,
    context: { anchor: n.anchor, version: n.version, current: a.version },
  }))
}
function describe(n: Annotation) {
  const status = n.resolved
    ? '已确认 v' + n.resolved.version
    : n.response
      ? '助手 v' + n.response.version + ' ' + n.response.state + ' ' + n.response.reason
      : '未处理'
  return JSON.stringify({ noteId: n.id, version: n.version, anchor: n.anchor, text: n.text, status })
}
export function noteSummary(a: Artifact, budget: number) {
  const open = annotations(a)
  const current = open.filter((n) => n.version === a.version)
  const notes = current.length ? current : open
  if (!notes.length) return ''
  const lines = []
  for (const n of notes) {
    const line = '第 ' + n.version + ' 版批注 ' + describe(n)
    if (line.length > budget) continue
    budget -= line.length + 1
    lines.push(line)
  }
  return [
    (current.length ? '当前版' : '较早版本') +
      '未关闭批注 ' +
      notes.length +
      ' 条，按所指版本核对，旧版位置可能已变。' +
      (notes.length < open.length
        ? '旧版另有 ' + (open.length - notes.length) + ' 条，用 recall 按需查看。'
        : '') +
      (lines.length < notes.length
        ? '还有 ' +
          (notes.length - lines.length) +
          ' 条，使用 recall({artifactId:"' +
          a.id +
          '"}) 取原文。'
        : ''),
    ...lines,
  ].join('\n')
}

export function updatedAnnotations(db: Store, t: Turn) {
  const events = t.noteUpdates
  if (!events?.length) return
  let budget = 1800
  const changes: string[] = []
  const seen = new Map<string, Artifact>()
  for (const { artifactId, noteId } of [...events].reverse()) {
    const a = seen.get(artifactId) ?? db.get('artifacts', artifactId)
    if (!a || a.taskId !== t.taskId) continue
    seen.set(a.id, a)
    const note = a.notes.find((n) => n.id === noteId)
    if (!note) continue
    const info = { artifactId, name: a.name, current: a.version }
    const entry = JSON.stringify(info) + ' ' + describe(note)
    const part =
      entry.length <= budget
        ? entry
        : JSON.stringify({ ...info, noteId, version: note.version, closed: !!note.resolved })
    if (part.length > budget) break
    budget -= part.length + 1
    changes.push(part)
  }
  return changes.length
    ? '本轮期间有批注更新，仅供核对所指版本。完整原文用 recall 传 artifactId 查看。\n' +
        changes.join('\n')
    : undefined
}

export function notePage(
  db: Store,
  taskId: string,
  query: {
    artifactId: string
    version?: number
    keyword?: string
    offset?: number
    includeResolved?: boolean
  },
) {
  const a = db.require('artifacts', query.artifactId)
  check(a.taskId === taskId, 'wrong_task', '只能读取本任务的批注。')
  if (query.version)
    check(
      a.editions.some((e) => e.version === query.version),
      'version',
      '找不到指定版本。',
    )
  const term = query.keyword?.toLowerCase()
  const notes = annotations(a, query.includeResolved).filter(
    (n) =>
      (!query.version || query.version === n.version) &&
      (!term || (n.anchor + '\n' + n.text).toLowerCase().includes(term)),
  )
  const start = query.offset ?? 0
  let offset = 0
  const lines = []
  for (const note of notes) {
    const line = describe(note) + '\n'
    if (offset + line.length > start) lines.push(line.slice(Math.max(0, start - offset)))
    offset += line.length
    if (offset - start > 8000) break
  }
  const page = lines
    .join('')
    .slice(0, 8000)
    .replace(/[\uD800-\uDBFF]$/, '')
  return (
    a.name +
    ' 当前 version=' +
    a.version +
    '，匹配 ' +
    notes.length +
    ' 条。' +
    (offset - start > page.length ? '继续读 offset=' + (start + page.length) : '已到末尾。') +
    '\n' +
    page
  )
}

export function respondToNotes(
  work: Work,
  job: Job,
  id: string,
  version: number,
  responses: { noteId: string; state: 'addressed' | 'question' | 'conflict'; reason: string }[],
) {
  const { db } = work
  return db.write(
    () => {
      const a = db.require('artifacts', id)
      check(
        a.taskId === job.taskId && work.current(job),
        'changed_artifact',
        '请重新读取本任务的最新版本。',
      )
      check(
        a.version === version,
        'changed_artifact',
        '请核对最新成果 version=' +
          a.version +
          '。记录去向时 version 填成果的当前版本，noteId 仍指原批注。',
      )
      const latest = a.editions.at(-1)!
      check(
        new Set(responses.map((r) => r.noteId)).size === responses.length,
        'duplicate_note',
        '每条批注只答复一次。',
      )
      for (const r of responses) {
        const note = a.notes.find((n) => n.id === r.noteId)
        check(note && !note.resolved, 'missing_note', '批注不存在或已经确认，请用 recall 查阅。')
        if (r.state === 'addressed')
          check(
            latest.turnId === job.turnId && latest.attempt === job.attempt && version > note.version,
            'no_edition',
            '先据批注修改当前文件，再说明本版已处理的部分。',
          )
        note.response = { state: r.state, reason: r.reason, turnId: job.turnId, version }
      }
      db.put('artifacts', a, job.taskId)
      return '已记录 ' + responses.length + ' 条处理意见，批注由用户确认后关闭。'
    },
    () => job.taskId,
  )
}
