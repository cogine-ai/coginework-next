import { correctionsOf } from '../../protocol/revisions.ts'
import type { Artifact, MaterialUse, PreparationDraft, Request, Turn } from '../../protocol/views.ts'
import type { Store } from '../store.ts'
import { textDocument } from '../../protocol/text-file.ts'
import { fileReferences } from './mentions.ts'
import { validName } from './resources.ts'
import { check } from '../errors.ts'
import { changesTo } from './inputs.ts'

export function preparingFor(turn: Turn) {
  return turn.requests.find((q) => q.preparation && !q.answer && q.revision === turn.revision)
}

const key = (s: string) => s.normalize('NFC').toLowerCase()
export function draftDeclarations(
  goal: string,
  files?: unknown,
  single?: unknown,
): PreparationDraft[] | undefined {
  const list: unknown[] = Array.isArray(files) ? [...files] : []
  if (typeof single === 'string' && single.trim()) list.push(single)
  if (!list.length)
    for (const ref of fileReferences(goal)) if (ref.role === 'output') list.push(ref.path)
  if (!list.length) return
  check(list.length <= 8, 'too_many_drafts', '一次最多准备 8 份相互独立的草稿。')
  const seen = new Set<string>()
  const items: PreparationDraft[] = []
  for (const entry of list) {
    const value = typeof entry === 'string' ? { name: entry } : (entry as PreparationDraft)
    check(value && typeof value.name === 'string', 'bad_draft', '请指定每份准备稿的文件名。')
    const name = validName(value.name)
    check(
      textDocument(name) || /\.(?:docx|pptx)$/i.test(name),
      'bad_draft',
      '请为每份准备稿指定可保存的文档名和扩展名。',
    )
    check(!seen.has(key(name)), 'duplicate_draft', '不能重复声明同一份准备稿。')
    seen.add(key(name))
    const from = value.from?.map((s) => s.trim())
    check(
      !from || (from.length > 0 && from.every(Boolean) && new Set(from).size === from.length),
      'bad_sources',
      '请列出每份草稿的独立资料，来源不能重复。',
    )
    items.push({ name, from })
  }
  check(
    !items.some((x) => x.from?.some((f) => seen.has(key(f)))),
    'draft_dependency',
    '等答复时只能准备彼此独立的草稿，请勿让一份依赖另一份。',
  )
  return items
}

export function preparationClause(text: string) {
  const match = text.match(
    /(?:^|(?<=[。\n；！;!，,])\s*)(?:在?等(?:待)?(?:我|用户)?(?:的)?(?:答复|回答|回复|选择|决定|确认)(?:的)?(?:期间|时候|同时|时)|(?:在此|这)期间|while (?:you wait(?: for my (?:reply|answer))?|waiting for (?:me|my (?:reply|decision|answer))))[，,：:\s]*([^\n。；！;!]{2,360}?)(?:$|[\n。；！;!]|\.(?=\s))/iu,
  )
  if (!match || match.index === undefined) return
  const clause = match[1]?.trim()
  if (
    !clause ||
    /(?:不要|不许|不用|无需|不必|禁止|别|暂停|什么也不|don't|do not|nothing|hold off)/iu.test(clause)
  )
    return
  if (
    !/(?:先|可|独立|同时|继续|请|查|读|看|整理|准备|汇总|核对|梳理|比对|\b(?:read|review|prepare|check|summarize|compare|look)\b)/iu.test(
      clause,
    )
  )
    return
  return {
    goal: clause,
    rest: (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim(),
  }
}

export function pendingDrafts(q: Request): PreparationDraft[] {
  const p = q.preparation
  if (!p || p.parked || q.answer) return []
  const drafts = p.history.at(-1)?.drafts
  return drafts ?? (p.file ? [{ name: p.file }] : [])
}

// Preserve common guides. Narrow to an independent subset only if each
// declared source has actually been opened and resolves without ambiguity.
export function draftInputs(
  db: Store,
  t: Turn,
  draft: PreparationDraft | undefined,
  all: MaterialUse[],
  old?: Artifact,
) {
  // Reuse the declaration only for a direct edit of a draft from this
  // question. A freshness check on another declared draft does not make
  // its sources dependencies. Keep shared, newly supplied and cited ones.
  const last = old?.editions.at(-1)
  if (old && last?.preparedFor && last.turnId === t.id && last.revision === t.revision) {
    const q = t.requests.find((q) => q.id === last.preparedFor)
    const part = q?.preparation?.history.find((h) =>
      h.drafts?.some((d) => d.artifactId === old.id && d.version === last.version && d.from?.length),
    )
    if (q?.answer && part?.end !== undefined) {
      const identity = (u: MaterialUse) => {
        const r = db.require('resources', u.resourceId)
        return u.policy === 'current' && r.rootId && r.path ? JSON.stringify([r.rootId, r.path]) : r.id
      }
      const own = new Set(last.inputs?.map(identity))
      const siblings = new Set<string>()
      for (const d of part.drafts ?? []) {
        if (!d.from?.length || !d.artifactId || d.artifactId === old.id) continue
        const file = db.get('artifacts', d.artifactId)
        if (file?.taskId !== t.taskId) continue
        const ed = file.editions.find((e) => e.version === d.version && e.preparedFor === q.id)
        for (const input of ed?.inputs ?? []) siblings.add(identity(input))
      }
      const earlier = new Set<string>()
      for (const [i, step] of t.steps.entries()) {
        if (step.status !== 'done' || !step.reading) continue
        const id = step.reading.resource.id
        if (i < part.end) earlier.add(id)
        else earlier.delete(id)
      }
      const answer = q.answer
      return all.filter((u) => {
        const id = identity(u)
        return (
          own.has(id) ||
          (!siblings.has(id) && !earlier.has(u.resourceId)) ||
          u.keys?.length ||
          answer.includes(u.name) ||
          answer.includes(db.require('resources', u.resourceId).name)
        )
      })
    }
  }
  if (!draft?.from?.length) return all
  const statements = [
    t.text,
    ...correctionsOf(t).map((c) => c.text),
    ...t.requests.flatMap((q) => q.preparation?.history.filter((h) => h.user).map((h) => h.goal) ?? []),
  ]
  const picked = new Set<string>()
  for (const key of draft.from) {
    const matches = all.filter((u) => {
      const r = db.require('resources', u.resourceId)
      return [u.resourceId, r.path, r.name].includes(key)
    })
    // The optional speaker label is not part of a quote. Only accept a
    // literal from the human, never a model summary or a missing filename.
    const quote = key.replace(/^(?:用户原话|user quote)\s*[:：]\s*/iu, '')
    if (
      !matches.length &&
      quote &&
      !/\.[a-z0-9]{1,12}$/iu.test(quote) &&
      statements.some((text) => text.includes(quote))
    )
      continue
    check(
      matches.length === 1,
      'unknown_source',
      '「' +
        draft.name +
        '」指定的资料「' +
        key +
        '」未读取或重名。请核对文件，引用用户原话时须逐字相符。',
    )
    picked.add(matches[0]!.resourceId)
  }
  return all.filter(
    (u) => picked.has(u.resourceId) || t.guides?.some((g) => g.resource.id === u.resourceId),
  )
}

export function checkPrepared(db: Store, t: Turn, q: Request) {
  for (const part of q.preparation?.history ?? []) {
    if (part.end === undefined) part.end = t.steps.length
    for (const row of part.drafts ?? []) {
      if (!row.artifactId) continue
      const file = db.get('artifacts', row.artifactId)
      const last = file?.editions.at(-1)
      if (
        !last ||
        file?.taskId !== t.taskId ||
        last.preparedFor !== q.id ||
        last.version !== row.version
      ) {
        row.issue = '草稿已换版，请核对当前版本。'
        continue
      }
      const changed = last.inputs?.flatMap((input) => {
        const [issue] = changesTo(db, [input], t.taskId)
        return issue ? [{ issue, previous: input.resourceId, path: input.name }] : []
      })
      if (changed?.length) {
        row.issue = changed.map((i) => i.issue).join('、')
        row.refresh = changed.map(({ previous, path }) => ({ previous, path }))
        const target = t.expected?.find((f) => f.name === row.name && f.state === 'pending')
        if (target && !target.artifactId) {
          target.artifactId = file.id
          target.after = last.version
        }
      }
    }
  }
}

// Reopen only invalidated live dependencies of the question that resumed.
// A pinned attachment and an arbitrary historical ID retain their meaning.
export function expiredDraftInput(t: Turn, sourceId: string) {
  return t.requests.some(
    (q) =>
      q.answer &&
      q.revision === t.revision &&
      !/快照|历史版|仍按旧|保留旧|as attached|snapshot/iu.test(q.answer) &&
      q.preparation?.history.some((part) =>
        part.drafts?.some((row) => row.refresh?.some((r) => r.previous === sourceId)),
      ),
  )
}

export function draftStatus(q: Request) {
  const rows = q.preparation?.history.flatMap((h) => h.drafts ?? [])
  if (!rows?.length) return ''
  return (
    '\n独立准备的实际记录如下。已保存且依据未变的部分沿用，不要重复写；还没准备的部分按最新要求处理。只重新核对有变化或依赖这次选择的部分。改已有成果前，先用 read_material 按 artifactId 读成果，并重读有变化的材料。\n' +
    JSON.stringify(
      rows.map((d) => ({
        name: d.name,
        version: d.version,
        artifactId: d.artifactId,
        ...(d.refresh?.length ? { 重读当前路径: d.refresh.map((r) => r.path) } : {}),
        status: d.issue ?? (d.artifactId ? '已保存' : '尚未保存'),
      })),
    )
  )
}
