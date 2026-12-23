import { activeAdoptions, adoption, withAdoptions, resultEdition } from './adoptions.ts'
import { awaitingEvidence, independentDraft } from './prerequisites.ts'
import { deliverables, deliveryTarget, matches } from '../../protocol/delivery.ts'
import type { Turn, VerifiedFile } from '../../protocol/views.ts'
import { packProject } from './projects.ts'
import { needsBundle, projectName } from '../../protocol/project.ts'
import { digest, type Store } from '../store.ts'
import { artifactsFor } from '../queries.ts'
import { changesTo } from './inputs.ts'
import { targetMatches } from './expectations.ts'
import { readResource } from './resources.ts'

export function deliveryCandidates(db: Store, turn: Turn, target = deliveryTarget(turn)) {
  if (!target) return []
  return withAdoptions(db, turn, artifactsFor(db, turn.taskId, [turn.id])).flatMap((artifact) => {
    if (!matches(target, artifact)) return []
    const edition = resultEdition(turn, artifact)
    return edition ? [{ artifact, edition }] : []
  })
}

// Publish receipts together. One good file must not mask a missing sibling.
// Verify immutable bytes and provenance, not the author's conclusions.
export function verifyDelivery(db: Store, turn: Turn, target = deliveryTarget(turn)) {
  if (
    !target &&
    (activeAdoptions(turn).length ||
      turn.expected?.length ||
      (turn.prerequisite?.proof && !turn.originals?.length))
  )
    target = 'file'
  const waiting = awaitingEvidence(turn)
  if ((waiting && !turn.prerequisite?.independentDrafts?.length) || !target || turn.status !== 'done')
    return
  const fail = (message: string) => {
    turn.error = message
    turn.status = 'failed'
  }
  const changed = changesTo(db, turn.prerequisite?.proof?.inputs, turn.taskId)
  if (changed.length) return fail('交付凭据已变化，请重新核对。' + changed.join('、'))
  for (const row of activeAdoptions(turn)) {
    const file = db.get('artifacts', row.artifactId)
    if (!file || file.taskId !== turn.taskId || !resultEdition(turn, file))
      return fail('拟沿用的成果又有变化，请重读后核对。')
  }
  const checked: VerifiedFile[] = []
  const sources = new Set<string>()
  for (const { artifact, edition } of deliveryCandidates(db, turn, target)) {
    const { resource, version } = edition
    if (waiting && (!edition.preparedFor || !independentDraft(turn, artifact.name))) continue
    const expected = turn.expected?.find(
      (f) => f.state !== 'cancelled' && targetMatches(f, artifact, edition),
    )
    if (turn.expected?.length && !expected) continue
    if (
      expected?.program &&
      !turn.actions?.some(
        (a) => a.state === 'confirmed' && a.programSignature === edition.programSignature,
      )
    )
      continue
    const stale = changesTo(db, edition.inputs, turn.taskId)
    if (stale.length)
      return fail('依据已更新，需重新生成「' + resource.name + '」。' + stale.join('、'))
    if (!resource.size) return fail('「' + resource.name + '」内容为空，请重新生成。')
    if (target === 'workbook' || target === 'pdf') {
      const message = '无法核对「' + resource.name + '」的来源，请检查原始资料后重试。'
      const source = artifact.derivedFrom?.resource
      const original = source && db.get('resources', source.id)
      if (!source || original?.hash !== source.hash || original.size !== source.size)
        return fail(message)
      if (!sources.has(source.id)) {
        try {
          readResource(db, original)
        } catch {
          return fail(message)
        }
        sources.add(source.id)
      }
    }
    try {
      let archive: VerifiedFile['archive']
      if (needsBundle(artifact, edition)) {
        const bytes = packProject(db, artifact.id, version)
        archive = { name: projectName(artifact, edition), hash: digest(bytes), size: bytes.byteLength }
      } else readResource(db, resource)
      if (expected) {
        expected.state = 'verified'
        delete expected.stale
        expected.artifactId = artifact.id
      }
      const reused = adoption(turn, artifact)
      checked.push({
        ...(reused ? { reused: { artifactId: artifact.id, reason: reused.reason } } : {}),
        version,
        name: resource.name,
        hash: resource.hash,
        resourceId: resource.id,
        archive,
      })
    } catch {
      return fail('无法核对「' + resource.name + '」的文件内容，请检查主机存储并重试。')
    }
  }
  // A usable preparation need not be redone when the missing record
  // arrives. It can never supply the receipt for the protected output.
  if (waiting) return
  const [first, ...additional] = checked
  if (
    !first &&
    turn.expected?.length &&
    ((!turn.required && turn.reply.trim()) || deliveryCandidates(db, turn, 'file').length)
  )
    return
  if (!first && (turn.changedSkill || (turn.prerequisite && !turn.required))) return
  if (!first)
    return fail('未生成指定文件「' + deliverables[target].label + '」。请补充资料或调整要求后重试。')
  turn.verified = additional.length ? { ...first, additional } : first
}
