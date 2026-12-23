import { changesTo, openedFiles, materialUse, pinned } from './files/inputs.ts'
import type { Store } from './store.ts'
import type { Turn } from '../protocol/views.ts'
import { z } from 'zod'
import type { Request } from '../protocol/views.ts'
import { check } from './errors.ts'

const prompts = z
  .array(
    z.object({
      prompt: z.string().trim().min(1).max(260),
      choices: z.array(z.string().trim().min(1).max(100)).max(8).default([]),
      multiple: z.boolean().default(false),
    }),
  )
  .min(1)
  .max(6)

export function question(args: Record<string, unknown>) {
  const title =
    String(args.question ?? '')
      .trim()
      .slice(0, 600) || '请补充信息'
  const parsed = prompts.safeParse(args.fields)
  const fields = parsed.success
    ? parsed.data.map((q) => ({ ...q, choices: [...new Set(q.choices)] }))
    : undefined
  const detail =
    fields
      ?.map((f, i) =>
        [
          i + 1 + '. ' + f.prompt,
          f.choices.length ? (f.multiple ? '可多选 · ' : '') + f.choices.join(' / ') : '',
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .join('\n') ?? ''
  return { kind: 'question' as const, title, options: [], detail, fields }
}

// Text-only adapters receive prompts in detail and can still reply in one message.
// Structured clients must answer the exact set of questions in the parked call.
export function resolveAnswer(request: Request, answer: string | string[][]) {
  if (typeof answer === 'string') return answer
  const fields = request.fields
  check(
    request.kind === 'question' && fields && answer.length === fields.length,
    'invalid_answer',
    '请逐项回答本次问题',
  )
  return answer
    .map((row, i) => {
      const field = fields[i]!
      check(
        row.length > 0 &&
          (field.multiple || row.length === 1) &&
          new Set(row).size === row.length &&
          row.filter((s) => !field.choices.includes(s)).length <= 1,
        'invalid_answer',
        '请核对第 ' + (i + 1) + ' 项回答',
      )
      return i + 1 + '. ' + field.prompt + '\n' + row.join('、')
    })
    .join('\n\n')
}

// Freeze version references, not whole documents or the model's interpretation.
// A late answer can still be useful even if a price or a draft has changed.
export function questionContext(db: Store, turn: Turn): Request['basis'] {
  const files = openedFiles(db, turn)
  const documents = db.list('artifacts', 'AND parent=? ORDER BY touched DESC LIMIT 10', turn.taskId)
  const visible = new Set(files.map((r) => r.id))
  const editions = documents.flatMap((f) => {
    const e = f.editions.findLast((e) => visible.has(e.resource.id))
    return e ? [{ id: f.id, name: f.name, version: e.version }] : []
  })
  const sources =
    turn.sources
      ?.filter(
        (s) =>
          s.origin?.revision === turn.revision && s.origin.attempt === turn.attempt && !s.unavailable,
      )
      .map((s) => s.id) ?? []
  const inputs = files.filter(
    (f) => !!f.rootId || !documents.some((a) => a.editions.some((e) => e.resource.id === f.id)),
  )
  const materials = inputs
    .slice(-24)
    .map((ref) => materialUse(ref, pinned(turn, ref) ? 'snapshot' : 'current'))
  if (!materials.length && !editions.length && !sources.length) return
  return {
    materials,
    editions,
    sources: sources.slice(-16),
    more: inputs.length > 24 || sources.length > 16 || undefined,
  }
}
export function refreshQuestion(db: Store, turn: Turn, q: Request) {
  const b = q.basis
  if (!b) return
  // Bound blocking reads at answer time. Large sets stay explicitly unchecked.
  let budget = 12_000_000
  const checked = b.materials.filter((m) => {
    if (m.policy !== 'current') return false
    const size = db.get('resources', m.resourceId)?.size ?? 0
    if (size > budget) {
      b.more = true
      return false
    }
    budget -= size
    return true
  })
  const changes = changesTo(db, checked, turn.taskId)
  for (const e of b.editions) {
    if (db.get('artifacts', e.id)?.version !== e.version) changes.push(e.name + ' 已换版')
  }
  for (const id of b.sources) {
    const old = turn.sources?.find((s) => s.id === id)
    if (
      old?.origin?.parameters &&
      turn.sources?.some(
        (s) =>
          s.tool === old.tool &&
          s.server === old.server &&
          s.captured > old.captured &&
          s.origin?.parameters === old.origin?.parameters &&
          s.resource.hash !== old.resource.hash,
      )
    )
      changes.push(old.server + '/' + old.tool + ' 查询结果已更新')
  }
  if (changes.length) b.changed = [...new Set(changes)]
}
