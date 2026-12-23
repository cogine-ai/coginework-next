import { activeAdoptions, withAdoptions } from '../files/adoptions.ts'
import { decisions, annotationFacts, noteStamp } from './records.ts'
import type { EvidenceCoverage, Resource, Turn } from '../../protocol/views.ts'
import { unfinishedLookup } from './lookup.ts'
import { traceIssue, trailRequest } from './trail.ts'
import { correctionsOf, turnFiles } from '../../protocol/revisions.ts'
import { digest, type Store } from '../store.ts'
import { readResource, sourceBytes } from '../files/resources.ts'
import { missingRefresh } from './refresh.ts'
import { pinned } from '../files/inputs.ts'
import { effectiveGuide } from '../project-context.ts'
import { predecessors, versionComparison } from '../continuation.ts'
import { artifactsFor } from '../queries.ts'

export { versionComparison }

// The chain is explicit. Never send a previous answer or a neighboring
// conversation to the independent reviewer as evidence for this one.
export function evidence(db: Store, turn: Turn) {
  const history = predecessors(db, turn)
  const turns = [...history.rows, turn]
  const requirements = turns.flatMap((row, i) => [
    { round: i + 1, text: row.text },
    ...row.requests.flatMap(
      (q) =>
        q.preparation?.history
          .filter((p) => p.user)
          .map((p) => ({ round: i + 1, revision: q.revision, text: p.goal })) ?? [],
    ),
    ...correctionsOf(row).map((c) => ({ round: i + 1, revision: c.revision, text: c.text })),
  ])
  const artifacts = withAdoptions(
    db,
    turn,
    artifactsFor(
      db,
      turn.taskId,
      turns.map((t) => t.id),
    ),
  )
  const authored = new Set(
    artifacts.flatMap((a) => a.editions.filter((e) => e.turnId).map((e) => e.resource.id)),
  )
  for (const row of turns) for (const used of activeAdoptions(row)) authored.add(used.resourceId)
  const sources = new Map<string, { ref: Resource; turnId: string; limited: boolean }>()
  const versions = new Map<string, Map<string, Resource>>()
  const citations = new Set<string>()
  const assigned = new Set(turns.flatMap((row) => turnFiles(row)))
  const superseded = new Set<string>()
  const missing = new Set<string>()
  const refresh = missingRefresh(turn)
  if (refresh) missing.add(refresh.detail)
  const comparison = versionComparison(turn)
  const archived = new Map<string, { ref: Resource; turnId: string; limited: boolean }>()
  const fixed = new Set<string>()
  const task = db.require('tasks', turn.taskId)
  const coverage: EvidenceCoverage = {
    requirements: turns.map((t) => ({ turnId: t.id, revision: t.revision })),
    sources: [],
    superseded: [],
    missing: [],
    limited: history.limited,
  }
  for (const row of turns) {
    const replace = /以.{0,10}(?:新|最新).{0,8}为准|更正|替换|取代|替代|作废|supersede|replace\b/i.test(
      [row.text, ...correctionsOf(row).map((c) => c.text)].join('\n'),
    )
    const put = (ref: Resource, key: string, limited = false) => {
      if (authored.has(ref.id)) return
      if (ref.rootId && ref.path) {
        const candidates = versions.get(key) ?? new Map<string, Resource>()
        candidates.set(ref.hash, ref)
        versions.set(key, candidates)
      }
      if (pinned(row, ref) && ref.rootId) fixed.add(ref.id)
      const prior = sources.get(key)
      if (prior && prior.ref.id !== ref.id) {
        if (comparison || fixed.has(prior.ref.id)) archived.set(prior.ref.id, prior)
        else superseded.add(prior.ref.id)
      }
      superseded.delete(ref.id)
      sources.set(key, { ref, turnId: row.id, limited })
    }
    const key = (ref: Resource) =>
      ref.rootId && ref.path ? JSON.stringify([ref.rootId, ref.path]) : ref.id
    for (const id of turnFiles(row)) {
      const ref = db.get('resources', id)
      if (!ref) {
        missing.add('未能找到已引用的附件。')
        continue
      }
      if (replace && !ref.rootId) {
        for (const [old, s] of sources)
          if (!s.ref.rootId && s.ref.name === ref.name && s.ref.id !== id) {
            sources.delete(old)
            if (comparison) archived.set(s.ref.id, s)
            else superseded.add(s.ref.id)
          }
      }
      put(ref, key(ref))
    }
    for (const ref of row.priorGuides ?? []) if (comparison) put(ref, key(ref))
    for (const g of row.guides ?? []) {
      const ref = effectiveGuide(row, g.resource)
      put(ref, key(ref), g.limited)
    }
    for (const ref of row.mounted ?? []) put(ref, key(ref))
    for (const step of row.steps) {
      const ref = step.reading?.resource
      if (ref && step.status === 'done' && (ref.rootId || !superseded.has(ref.id))) put(ref, key(ref))
    }
    for (const d of row.delegations ?? [])
      if (d.revision === row.revision && d.attempt === row.attempt) {
        if (d.state !== 'done') missing.add('查证未完成 · ' + d.question.slice(0, 120))
        if ((d.sourceCount ?? 0) > d.sources.length) coverage.limited = true
        for (const id of d.cited ?? []) citations.add(id)
        for (const ref of d.sources) put(ref, key(ref), d.incompleteIds?.includes(ref.id))
      }
    for (const s of row.sources ?? []) {
      const k = s.origin?.parameters
        ? JSON.stringify([s.server, s.tool, s.version, s.origin.connection, s.origin.parameters])
        : s.resource.id
      put(
        s.resource,
        k,
        !!s.unavailable || s.limited || s.more || s.content === 'empty' || s.content === 'reference',
      )
    }
  }
  let bytes = 0
  const included = new Map<string, Resource>()
  // Ordering by tool completion alone cannot distinguish an immutable
  // re-read from a fresh capture. Use only a version we actually observed.
  const ranked = [...sources.entries()].sort(
    ([, a], [, b]) => Number(citations.has(b.ref.id)) - Number(citations.has(a.ref.id)),
  )
  for (const [key, source] of ranked) {
    let ref = source.ref
    const { turnId, limited } = source
    if (included.has(ref.id) || superseded.has(ref.id)) continue
    if (ref.path && ref.rootId && !fixed.has(ref.id)) {
      try {
        bytes += ref.size
        if (!task.roots.includes(ref.rootId) && !assigned.has(ref.id))
          missing.add('工作目录已移除，无法核对 ' + ref.path)
        else if (bytes > 24_000_000) coverage.limited = true
        else {
          const current = versions.get(key)?.get(digest(sourceBytes(db, ref.rootId, ref.path)))
          if (!current) missing.add(ref.path + ' 已有新版本，请重新读取。')
          else if (current.id !== ref.id) {
            if (comparison) archived.set(ref.id, source)
            else superseded.add(ref.id)
            superseded.delete(current.id)
            ref = current
          }
        }
      } catch {
        missing.add(ref.path + ' 已不可用，请补充最新原件。')
      }
    }
    if (included.size >= 32) {
      coverage.limited = true
      coverage.omitted = (coverage.omitted ?? 0) + 1
      continue
    }
    if (limited) coverage.limited = true
    included.set(ref.id, ref)
    coverage.sources.push({
      turnId,
      resourceId: ref.id,
      name: ref.path ?? ref.name,
      hash: ref.hash,
      policy: ref.rootId && !fixed.has(ref.id) ? 'current' : 'snapshot',
    })
  }
  for (const { ref, turnId } of archived.values()) {
    if (included.has(ref.id)) continue
    if (included.size >= 32 || (bytes += ref.size) > 24_000_000) {
      coverage.limited = true
      continue
    }
    try {
      readResource(db, ref)
    } catch {
      missing.add((ref.path ?? ref.name) + ' 的历史原件不可用。')
      continue
    }
    included.set(ref.id, ref)
    coverage.sources.push({
      turnId,
      resourceId: ref.id,
      name: ref.path ?? ref.name,
      hash: ref.hash,
      policy: fixed.has(ref.id) ? 'snapshot' : 'history',
    })
  }
  const gap = unfinishedLookup(turns)
  if (gap) missing.add(gap.detail)
  if (turn.synthesis?.reason === 'rounds') missing.add('已到执行上限，不能确认全部材料已查完。')
  for (const b of turn.blocked ?? [])
    if (!b.dismissed && b.revision === turn.revision) missing.add(b.detail)
  coverage.superseded = [...superseded].slice(0, 64)
  coverage.missing = [...missing]
  // Include notes only on work actually read, produced or explicitly continued.
  const connected = new Map(artifacts.map((a) => [a.id, a]))
  const opened = turns.flatMap((t) =>
    t.steps.flatMap((s) =>
      s.status === 'done' && s.reading && !s.reading.resource.path ? [s.reading.resource.id] : [],
    ),
  )
  if (opened.length)
    for (const file of db.list(
      'artifacts',
      "AND parent=? AND EXISTS (SELECT 1 FROM json_each(body,'$.editions') WHERE json_extract(value,'$.resource.id') IN (SELECT value FROM json_each(?)))",
      turn.taskId,
      JSON.stringify(opened),
    ))
      connected.set(file.id, file)
  const choices = turns.flatMap((t, i) => decisions(t, i + 1))
  const notes = [...connected.values()].flatMap(annotationFacts)
  if (choices.length) coverage.decisions = choices.length
  if (notes.length) coverage.notes = notes.length
  return {
    artifacts,
    materials: included,
    requirements,
    coverage,
    facts: [...choices, ...notes],
    snapshots: [...connected.values()].map((a) => ({ id: a.id, stamp: noteStamp(a), name: a.name })),
  }
}

// An explicit trail can be checked without a second model. Only use small,
// already opened immutable text, never fetch additional files on its behalf.
export function unfinishedTrail(db: Store, turn: Turn) {
  const refresh = missingRefresh(turn)
  if (refresh) return refresh
  if (turn.steps.some((s) => s.lookup) || turn.continueFrom) {
    const lookup = unfinishedLookup([...predecessors(db, turn).rows, turn])
    if (lookup) return { detail: lookup.detail }
  }
  if (
    turn.review ||
    turn.synthesis?.reason === 'rounds' ||
    turn.verified ||
    (!turn.continueFrom && !turn.inlineText?.length && !turn.steps.some((s) => s.reading))
  )
    return
  const turns = [...predecessors(db, turn).rows, turn]
  const requirements = turns.flatMap((t) => [{ text: t.text }, ...correctionsOf(t)])
  const { terminal, ordered } = trailRequest(requirements)
  if (!terminal && !ordered) return
  if (/(?:先|本轮|暂时)(?:只|仅|不要)|分批给你|只记录|尚未送来/i.test(requirements.at(-1)!.text)) return
  const refs = new Map<string, Resource>()
  for (const t of turns) {
    for (const id of t.inlineText ?? []) {
      if (!t.files.includes(id)) continue
      const ref = db.get('resources', id)
      if (!ref) continue
      const name = ref.path ?? ref.name
      if (refs.has(name) && refs.get(name)!.rootId !== ref.rootId) return
      refs.set(name, ref)
    }
    for (const step of t.steps) {
      const r = step.reading?.resource
      if (!r || step.status !== 'done' || !['read_material', 'workspace_files'].includes(step.name))
        continue
      const name = r.path ?? r.name
      if (refs.has(name) && refs.get(name)!.rootId !== r.rootId) return
      refs.set(name, r)
    }
  }
  const sources: { name: string; text: string }[] = []
  let budget = 96000
  for (const [name, r] of refs) {
    if (!r.mime.startsWith('text/') || (budget -= r.size) < 0 || sources.length >= 32) return
    try {
      sources.push({ name, text: readResource(db, r).toString('utf8') })
    } catch {
      return
    }
  }
  if (!sources.length) return
  const issue = traceIssue(requirements, sources, [turn.reply])
  if (issue) return { detail: issue.detail, reference: issue.at ? refs.get(issue.at)?.id : undefined }
}
