import { turnFiles } from '../protocol/revisions.ts'
import type { ActionOf } from '../protocol/commands.ts'
import type { Artifact, Task } from '../protocol/views.ts'
import { Store, key } from './store.ts'
import { linkFile, canRead } from './files/artifacts.ts'
import { check } from './errors.ts'

/** Detach finished inputs and their immutable resources, never a live execution or pending decision. */
export function branch(
  db: Store,
  parent: Task,
  action: ActionOf<'task.branch'>,
  preferred: string,
  before?: string,
) {
  const boundary = before ?? action.fromTurn
  const end = boundary
    ? db.rows('turns', "AND parent=? AND id=? AND state='done'", parent.id, boundary)[0]
    : undefined
  check(!boundary || end, 'bad_turn', '只能从已完成的轮次分叉')
  const includes = (time: number) =>
    !end || (before ? time < end.value.created : time <= (end.value.finished ?? end.value.created))
  const rows = db.list(
    'turns',
    "AND parent=? AND state='done' AND seq<=? ORDER BY seq",
    parent.id,
    end ? end.seq - (before ? 1 : 0) : Number.MAX_SAFE_INTEGER,
  )
  const now = Date.now()
  const task: Task = {
    id: key(),
    title:
      action.title ?? ((action.mode === 'aside' ? '侧聊 · ' : '分支 · ') + parent.title).slice(0, 128),
    agentId: parent.agentId,
    model: parent.legacy ? (db.require('agents', parent.agentId).model ?? preferred) : parent.model,
    roots: parent.roots,
    pinned: false,
    archived: false,
    paused: false,
    created: now,
    updated: now,
    status: 'idle',
    origin: 'direct',
    parent: { id: parent.id, mode: before ? 'edit' : action.mode, at: before ?? rows.at(-1)?.id },
  }
  db.task(task)
  const copies = new Map<string, string>()
  // Receipt links stay inside the branch even for an unchanged human edit.
  const artifacts = db.list('artifacts', 'AND parent=?', parent.id)
  const localIds = new Map(artifacts.map((a) => [a.id, key()]))
  const temporary = new Set(
    rows.flatMap((row) => turnFiles(row).filter((id) => !row.files.includes(id))),
  )
  let anchor: { taskId: string; turnId: string; attempt: number } | undefined
  for (const old of rows) {
    const id = key()
    copies.set(old.id, id)
    for (const file of old.files) linkFile(db, task.id, db.require('resources', file))
    for (const step of old.steps)
      if (step.reading && !temporary.has(step.reading.resource.id))
        linkFile(db, task.id, step.reading.resource)
    for (const snapshot of old.sources ?? []) linkFile(db, task.id, snapshot.resource)
    for (const d of old.delegations ?? [])
      for (const r of d.sources) if (!temporary.has(r.id)) linkFile(db, task.id, r)
    for (const w of old.workspace ?? [])
      for (const f of w.files) if (f.patch) linkFile(db, task.id, f.patch, true)
    if (old.review?.coverage) {
      for (const r of [...old.review.coverage.sources, ...old.review.coverage.requirements])
        r.turnId = copies.get(r.turnId) ?? r.turnId
    }
    for (const receipt of old.verified ? [old.verified, ...(old.verified.additional ?? [])] : []) {
      if (!receipt.reused) continue
      const localId = localIds.get(receipt.reused.artifactId)
      if (localId) receipt.reused.artifactId = localId
      else delete receipt.reused
    }
    for (const q of old.requests)
      for (const part of q.preparation?.history ?? [])
        for (const draft of part.drafts ?? [])
          if (draft.artifactId) draft.artifactId = localIds.get(draft.artifactId)
    db.turn({
      ...old,
      lesson: undefined,
      experiment: undefined,
      originals: undefined,
      reversal: undefined,
      adoptions: undefined,
      expected: undefined,
      copies: undefined,
      originalId: undefined,
      followUp: undefined,
      blocked: undefined,
      outcome: old.outcome
        ? {
            ...old.outcome,
            originals: undefined,
            remaining: old.outcome.remaining.filter(
              (r) => !['edit', 'output', 'followup', 'check', 'action', 'program'].includes(r.kind),
            ),
          }
        : undefined,
      continueFrom: old.continueFrom ? copies.get(old.continueFrom) : undefined,
      id,
      taskId: task.id,
      requests: old.requests.filter((x) => x.answer !== undefined),
    })
    const plan = db.get('plans', old.id)
    if (plan) {
      const source = plan.source ?? { taskId: parent.id, turnId: old.id, attempt: old.attempt }
      db.put('plans', { ...plan, id, source }, task.id)
      if (old.model !== 'workbench' && !old.experiment) anchor = source
    }
  }
  if (anchor) db.put('branches', { id: task.id, ...anchor })
  const files = new Map<string, Artifact>()
  for (const a of artifacts) {
    const editions = a.editions
      .filter((e) => (e.turnId ? copies.has(e.turnId) : includes(e.created)))
      .map((e) => ({ ...e, turnId: e.turnId ? copies.get(e.turnId) : undefined }))
    if (!editions.length) continue
    const version = editions.at(-1)!.version
    const notes = a.notes.filter(
      (note) => editions.some((e) => e.version === note.version) && includes(note.created),
    )
    for (const edition of editions) linkFile(db, task.id, edition.resource, true)
    files.set(a.id, { ...a, id: localIds.get(a.id)!, taskId: task.id, editions, version, notes })
  }
  // Resolve after assigning all IDs. A historical branch must never look up
  // an edition through the parent task, even if both share immutable bytes.
  for (const copy of files.values()) {
    const source = copy.derivedFrom
    if (source?.artifactId) {
      const local = files.get(source.artifactId)
      if (
        local?.editions.some(
          (e) => e.version === source.version && e.resource.id === source.resource.id,
        )
      )
        source.artifactId = local.id
      else delete copy.derivedFrom
    } else if (
      source &&
      !temporary.has(source.resource.id) &&
      !canRead(db, task.id, source.resource.id)
    )
      delete copy.derivedFrom
    db.put('artifacts', copy, task.id)
  }
  return { taskId: task.id }
}

// Independent forks have their own lifecycle. Restoring a parent must not
// resurrect a side conversation the user previously archived by hand.
export function archive(db: Store, task: Task, value: boolean) {
  check(!value || !task.active, 'busy', '请先停止当前工作')
  delete task.archivedWith
  task.archived = value
  const pending = [task.id]
  const seen = new Set<string>()
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    const children = db.list(
      'tasks',
      `AND json_extract(body,'$.parent.id')=? AND json_extract(body,'$.parent.mode') IN ('aside','delegate')`,
      id,
    )
    for (const child of children) {
      if (value ? child.archived : child.archivedWith !== id) continue
      check(!value || !child.active, 'busy', '请先停止正在执行的侧聊')
      db.task({ ...child, archived: value, archivedWith: value ? id : undefined })
      pending.push(child.id)
    }
  }
}
