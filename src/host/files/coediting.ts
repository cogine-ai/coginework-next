import { diffArrays } from 'diff'
import type { Artifact, Turn } from '../../protocol/views.ts'
import { z } from 'zod'
import { check, WorkError } from '../errors.ts'
import type { Work, Job } from '../work.ts'
import type { Store } from '../store.ts'
import { readResource } from './resources.ts'

type Change = { start: number; end: number; lines: string[] }

function changes(base: string[], next: string[]) {
  const diff = diffArrays(base, next, { timeout: 40, maxEditLength: 2000 })
  if (!diff) return
  const edits: Change[] = []
  let at = 0
  for (const piece of diff) {
    if (!piece.added && !piece.removed) {
      at += piece.count
      continue
    }
    let edit = edits.at(-1)
    if (!edit || edit.end !== at) {
      edit = { start: at, end: at, lines: [] }
      edits.push(edit)
    }
    if (piece.removed) edit.end = at += piece.count
    else edit.lines.push(...piece.value)
  }
  return edits
}

// Positions in both diffs refer to the same immutable text, never to a
// shifted line number in the new file. Adjacent ranges do not overlap.
export function mergeText(base: string, current: string, proposal: string): string | undefined {
  if (base === current || current === proposal) return proposal
  if (base === proposal) return current
  const lines = base.split('\n')
  const human = changes(lines, current.split('\n'))
  const other = changes(lines, proposal.split('\n'))
  if (!human || !other) return
  const merged: string[] = []
  let at = 0,
    previous: Change | undefined
  for (const part of [...human, ...other].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (previous && (part.start < at || (part.start === previous.start && part.end === previous.end))) {
      if (
        part.start === previous.start &&
        part.end === previous.end &&
        part.lines.length === previous.lines.length &&
        part.lines.every((line, i) => line === previous!.lines[i])
      )
        continue
      return
    }
    for (; at < part.start; at++) merged.push(lines[at]!)
    merged.push(...part.lines)
    at = part.end
    previous = part
  }
  for (; at < lines.length; at++) merged.push(lines[at]!)
  return merged.join('\n')
}

export function editionLabel(file: Artifact) {
  return `${file.name}（artifactId=${file.id}，version=${file.version}，文件 ID=${file.editions.at(-1)!.resource.id}）`
}

// A missing file name is not evidence that the caller meant the only
// recent result. Return exact handles for this task, never an inferred match.
export function resultHint(db: Store, taskId: string) {
  const choices = db
    .list('artifacts', 'AND parent=? ORDER BY touched DESC LIMIT 5', taskId)
    .map(({ name, id: source, version }) => ({ name, source, version }))
  return choices.length
    ? ' 如果指已交付的成果，请按下列原名或 source 用 read_material 先读。修改成果传 artifactId（同 source）和已读 version，不传 target。最近成果 ' +
        JSON.stringify(choices)
    : ''
}

export function baseFor(work: Work, job: Job, turn: Turn, id: string, version?: number) {
  const file = work.db.require('artifacts', id)
  check(file.taskId === job.taskId, 'wrong_task', '成果不属于本任务')
  const reads = turn.steps.slice(turn.revisedAfterStep ?? 0)
  // Re-reading a newer human edit must not authorize resubmitting a stale
  // draft. A second edit may instead start at a verified save from this run.
  const latestSave = file.editions.findLast(
    (e) => e.turnId === turn.id && e.attempt === turn.attempt && e.revision === turn.revision,
  )
  const editions = new Map(file.editions.map((e) => [e.resource.id, e]))
  const observed = reads.flatMap((s) =>
    s.status === 'done' && s.reading && editions.has(s.reading.resource.id) ? [s.reading] : [],
  )
  const first = observed.find((r) => r.resource.id === latestSave?.resource.id) ?? observed[0]
  const base = first && editions.get(first.resource.id)
  const viewed =
    observed.find((r) => r.resource.id === first?.resource.id && !r.point.offset && !r.point.query) ??
    first
  const tip = '请用 read_material 读取最新成果。' + editionLabel(file)
  check(base, 'unread_document', tip)
  check(
    version === undefined || version === base.version,
    'wrong_base',
    '版本与实际阅读记录不符。' + tip,
  )
  return { file, base, point: viewed!.point, tip }
}

export type TextEdit = { before: string; after: string }
export function patchText(text: string, edits: TextEdit[]) {
  const patches = edits
    .map(({ before, after }) => {
      const at = text.indexOf(before)
      check(
        before && at >= 0 && text.indexOf(before, at + 1) < 0,
        'ambiguous_excerpt',
        '每处原文必须唯一，请带上字段名或相邻文字。',
      )
      return { at, end: at + before.length, after }
    })
    .sort((a, b) => a.at - b.at)
  let at = 0,
    updated = ''
  for (const p of patches) {
    check(at <= p.at, 'overlap', '修改范围相互重叠，请合并为一处。')
    updated += text.slice(at, p.at) + p.after
    at = p.end
  }
  return updated + text.slice(at)
}

// When only a neighbouring field changed on a line, a unique anchor may
// still be safe. Both the complete field and its position must match. A
// substring such as "数量：15" inside a newer "数量：150" is not a match.
function rebaseFields(base: string, current: string, edits: TextEdit[]) {
  const separate = /[\t|｜,，;；\n]/u
  const index = (s: string, at: number) => {
    let left = at,
      right = at
    while (left > 0 && !separate.test(s[left - 1]!)) left--
    while (right < s.length && !separate.test(s[right]!)) right++
    return { field: s.slice(left, right), position: s.slice(0, left).split(separate).length }
  }
  for (const edit of edits) {
    if (separate.test(edit.before) || separate.test(edit.after)) return
    const at = current.indexOf(edit.before)
    if (at < 0 || current.indexOf(edit.before, at + 1) >= 0) return
    const was = index(base, base.indexOf(edit.before))
    const now = index(current, at)
    if (was.position !== now.position || was.field !== now.field) return
  }
  return patchText(current, edits)
}

export function namedResults(work: Work, taskId: string, name: string) {
  return work.db.list(
    'artifacts',
    "AND parent=? AND json_extract(body,'$.name')=? LIMIT 2",
    taskId,
    name,
  )
}

export function proposedEdit(
  work: Work,
  job: Job,
  turn: Turn,
  id: string,
  version: number | undefined,
  update: string | TextEdit[],
) {
  const { file, base, point, tip } = baseFor(work, job, turn, id, version)
  check(file.kind === 'markdown' || file.kind === 'text', 'wrong_format', '只能定点修改文本成果')
  const current = file.editions.at(-1)!
  const text = readResource(work.db, base.resource).toString('utf8')
  const latest = base === current ? text : readResource(work.db, current.resource).toString('utf8')
  if (typeof update === 'string')
    check(
      !point.query && !point.offset && text.length <= 14000,
      'partial_read',
      '仅阅读部分内容，请用 edit_document 定点修改。',
    )
  const proposed = typeof update === 'string' ? update : patchText(text, update)
  check(proposed.trim() && proposed.length <= 600000, 'bad_document', '请提供 60 万字以内的正文', 422)
  const merged =
    mergeText(text, latest, proposed) ??
    (typeof update === 'string' ? undefined : rebaseFields(text, latest, update))
  return { file, base, proposed, merged, text, latest, tip }
}

function changedText(base: string, text: string) {
  const lines = base.split('\n')
  const diff = changes(lines, text.split('\n'))
  if (!diff) return '改动过大。可以把建议另存后对照两份文件。'
  return diff
    .slice(0, 6)
    .map((p) => '第 ' + (p.start + 1) + ' 行附近 · ' + (p.lines.join('\n').slice(0, 220) || '删除'))
    .join('\n')
}
export function officeUpdate(work: Work, job: Job, turn: Turn, id: string, version?: number) {
  const { file, base } = baseFor(work, job, turn, id, version)
  check(file.kind === 'office', 'wrong_format', '请保留成果格式。')
  // Re-rendering Office from Markdown cannot preserve manual layout, images
  // or comments. Even a fresh textual preview is not permission to drop them.
  const protect = file.version !== base.version || file.editions.some((e) => !e.turnId)
  return { file, base, protect }
}

export function checkConcurrentEdit(work: Work, job: Job, args: Record<string, unknown>) {
  const turn = work.current(job)
  if (!turn || typeof args.artifactId !== 'string') return
  const parsed = proposal.safeParse(args.edits ?? args.body)
  if (!parsed.success) return
  try {
    if (
      typeof parsed.data === 'string' &&
      work.db.get('artifacts', args.artifactId)?.kind === 'office'
    ) {
      const { file, base, protect } = officeUpdate(
        work,
        job,
        turn,
        args.artifactId,
        typeof args.version === 'number' ? args.version : undefined,
      )
      if (!protect) return
      return {
        kind: 'question' as const,
        title: '保留「' + file.name + '」第 ' + file.version + ' 版，是否另存建议？',
        translations: {
          en: {
            title: 'Keep “' + file.name + '” v' + file.version + ' and save the suggestion separately?',
            detail:
              'The assistant read v' +
              base.version +
              '. Regenerating the document could lose edits, comments or formatting. The original will be kept.\n\nSuggestion\n' +
              parsed.data.slice(0, 960) +
              (parsed.data.length > 960 ? '…' : ''),
          },
        },
        detail:
          '助手读取了第 ' +
          base.version +
          ' 版。重新生成整份文档可能丢失人工修改、批注或排版。原件会保留。\n\n建议内容\n' +
          parsed.data.slice(0, 960) +
          (parsed.data.length > 960 ? '…' : ''),
        options: ['保留当前稿', '另存建议副本'],
      }
    }
    const plan = proposedEdit(
      work,
      job,
      turn,
      args.artifactId,
      typeof args.version === 'number' ? args.version : undefined,
      parsed.data,
    )
    if (plan.merged !== undefined) return
    const { file, base, latest, text, proposed } = plan
    const current = changedText(text, latest)
    const suggestion = changedText(text, proposed)
    return {
      kind: 'question' as const,
      translations: {
        en: {
          title: 'Overlapping changes in “' + file.name + '”. Kept v' + file.version + '.',
          detail: [
            'The assistant read v' +
              base.version +
              '. The copy only includes suggestions based on that version.',
            'Current draft',
            current,
            'Assistant’s suggestion',
            suggestion,
          ].join('\n'),
        },
      },
      title: '「' + file.name + '」同一位置有改动，已保留第 ' + file.version + ' 版',
      detail: [
        '助手读取了第 ' + base.version + ' 版。副本仅包含基于该版的建议。',
        '当前稿',
        current,
        '助手建议',
        suggestion,
      ].join('\n'),
      options: ['保留当前稿', '另存建议副本'],
    }
  } catch (e) {
    // Invalid references and ambiguous anchors get an ordinary tool error.
    if (!(e instanceof WorkError)) throw e
  }
}
const proposal = z.union([
  z.string().max(600000),
  z
    .array(z.object({ before: z.string().min(1).max(32000), after: z.string().max(60000) }))
    .min(1)
    .max(32),
])
