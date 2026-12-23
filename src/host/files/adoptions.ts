import type { Artifact, Turn } from '../../protocol/views.ts'
import { deliverableEdition, deliveryTarget, matches } from '../../protocol/delivery.ts'
import { isPage } from '../../protocol/page.ts'
import type { Store } from '../store.ts'
import { check } from '../errors.ts'
import { readResource } from './resources.ts'
import { requireCurrent } from './inputs.ts'
import { awaitingEvidence, requirePrerequisite } from './prerequisites.ts'
import { preparingFor } from './prepared.ts'

// Reading an existing result is common. Only offer adoption when it could
// settle a real delivery or when the person asked to keep that version.
export function mayAdopt(t: Turn, file: Artifact) {
  const last = file.editions.at(-1)
  if (
    !last ||
    file.taskId !== t.taskId ||
    file.original ||
    file.derivedFrom ||
    !['text', 'markdown'].includes(file.kind) ||
    isPage(file.name) ||
    last.programSignature ||
    last.preparedFor ||
    deliverableEdition(last, t) ||
    t.reviewScope ||
    t.reversal ||
    t.refreshOf ||
    t.originals?.length ||
    t.skill ||
    preparingFor(t) ||
    awaitingEvidence(t) ||
    !matches(deliveryTarget(t) ?? 'file', file)
  )
    return false
  if (t.expected?.length)
    return t.expected.some(
      (f) =>
        f.state === 'pending' &&
        !f.program &&
        (!f.verbatimHash || f.verbatimHash === last.resource.hash) &&
        f.name === file.name &&
        (!f.artifactId || f.artifactId === file.id) &&
        file.version > (f.after ?? 0),
    )
  const words = t.correction?.text ?? t.text
  if (
    /(?:沿用|直接用|就用|保留现|已经?手动|我(?:自己)?改好|复用|use (?:this|the current)|as[ -]is)/iu.test(
      words,
    )
  )
    return words.includes(file.name) || !!t.continueFrom
  const failed = t.steps
    .slice(t.revisedAfterStep ?? 0)
    .findLast(
      (s) => (s.name === 'edit_document' || s.name === 'write_document') && s.status === 'error',
    )
  return !!failed && (failed.summary.includes(file.id) || failed.summary.includes(file.name))
}

export function adoptDocument(
  db: Store,
  t: Turn,
  args: {
    artifactId: string
    version: number
    quote: string
    reason: string
  },
) {
  const file = db.require('artifacts', args.artifactId)
  const last = file.editions.at(-1)!
  check(
    mayAdopt(t, file) && file.version === args.version,
    'wrong_edition',
    '这份成果不是当前可沿用的交付目标，请核对任务和最新版本。',
  )
  const read = t.steps.slice(t.revisedAfterStep ?? 0).some((s) => {
    const r = s.reading
    return (
      s.status === 'done' &&
      r?.resource.id === last.resource.id &&
      !r.point.query &&
      !r.point.offset &&
      r.point.range?.unit === 'text' &&
      r.point.range.complete
    )
  })
  check(read, 'unread_document', '须先用 read_material 完整读取这份最新成果。')
  const text = readResource(db, last.resource).toString('utf8')
  check(
    args.reason.trim() && args.quote.trim() && text.includes(args.quote),
    'bad_quote',
    '请提供最新正文中能核对要求的原文片段和沿用理由。',
  )
  requireCurrent(db, last.inputs, t.taskId)
  requirePrerequisite(db, t)
  const keep = activeAdoptions(t).filter((r) => r.artifactId !== file.id)
  check(keep.length < 32, 'too_many_files', '一次最多沿用 32 份文件。')
  t.adoptions = [
    ...keep,
    {
      artifactId: file.id,
      version: file.version,
      resourceId: last.resource.id,
      attempt: t.attempt,
      revision: t.revision,
      reason: args.reason.trim(),
    },
  ]
  return '已读回「' + file.name + '」第 ' + file.version + ' 版，沿用原文，没有另写文件。'
}

export function activeAdoptions(t: Turn) {
  return t.adoptions?.filter((r) => r.revision === t.revision && r.attempt === t.attempt) ?? []
}

// Do not add adopted files to the write journal or the undo group. Resolve
// them only at delivery, review and channel-export boundaries.
export function withAdoptions(db: Store, t: Turn, files: Artifact[]) {
  const result = [...files]
  for (const row of activeAdoptions(t)) {
    if (result.some((a) => a.id === row.artifactId)) continue
    const file = db.get('artifacts', row.artifactId)
    if (file?.taskId === t.taskId) result.push(file)
  }
  return result
}
export function adoption(t: Turn, a: Artifact) {
  return activeAdoptions(t).find(
    (r) =>
      r.artifactId === a.id &&
      r.version === a.version &&
      r.resourceId === a.editions.at(-1)?.resource.id,
  )
}
export function resultEdition(t: Turn, a: Artifact) {
  return adoption(t, a) ? a.editions.at(-1) : a.editions.findLast((e) => deliverableEdition(e, t))
}
