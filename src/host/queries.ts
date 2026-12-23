import { englishDiagnostic } from './user-messages.ts'
import { canRead } from './files/artifacts.ts'
import { outputDetail } from '../protocol/outcome.ts'
import { turnFiles } from '../protocol/revisions.ts'
import { findTasks } from './search.ts'
import type { Item, Task, Turn } from '../protocol/views.ts'
import { Store } from './store.ts'
import { check } from './errors.ts'

export function taskPage(
  db: Store,
  q = '',
  archived = false,
  limit = 60,
  offset = 0,
  agentId?: string,
  origin?: string,
) {
  check(
    Number.isSafeInteger(limit) &&
      limit > 0 &&
      limit <= 150 &&
      Number.isSafeInteger(offset) &&
      offset >= 0,
    'bad_page',
    '分页范围无效',
    400,
  )
  const terms = q.toLowerCase().trim().slice(0, 128)
  if (terms) return findTasks(db, terms, archived, limit, offset, agentId, origin)
  const result = db.list(
    'tasks',
    `AND json_extract(body,'$.archived')=?
   ${agentId ? 'AND parent=?' : ''}
   ${origin ? "AND json_extract(body,'$.origin')=?" : ''}
   ORDER BY json_extract(body,'$.pinned') DESC,touched DESC,seq DESC LIMIT ? OFFSET ?`,
    Number(archived),
    ...(agentId ? [agentId] : []),
    ...(origin ? [origin] : []),
    limit + 1,
    offset,
  )
  return { tasks: result.slice(0, limit), hasMore: result.length > limit }
}

import { followUps } from './follow-ups.ts'
import { originalKey } from './files/original-target.ts'

// Compute this on read. The older receipt is historical evidence; it
// should not become a second write control after a later proposal.
function annotateTargets(db: Store, turn: Turn) {
  if (turn.status !== 'done') return
  for (const o of turn.originals ?? []) {
    const f = o.source
    if (!o.artifactId || !f?.rootId || !f.path) continue
    const latest = db.get('editTargets', originalKey(turn.taskId, f.rootId, f.path))
    if (latest && latest.turnId !== turn.id) o.supersededBy = latest.turnId
  }
}

export function itemPage(db: Store, taskId: string, before?: number, limit = 25): Item {
  check(
    Number.isSafeInteger(limit) &&
      limit >= 1 &&
      limit <= 100 &&
      (before === undefined || (Number.isSafeInteger(before) && before > 0)),
    'bad_page',
    '分页范围无效',
    400,
  )
  const task = db.require('tasks', taskId)
  const rows = db.rows(
    'turns',
    "AND parent=? AND seq<? AND state NOT IN ('removed','queued') ORDER BY seq DESC LIMIT ?",
    taskId,
    before ?? Number.MAX_SAFE_INTEGER,
    limit + 1,
  )
  const more = rows.length > limit
  const page = rows.slice(0, limit).reverse()
  const turns = page.map((row) => row.value)
  for (const t of turns) {
    annotateTargets(db, t)
    const error = t.error && englishDiagnostic(t.error)
    if (error) t.translations = { en: { error } }
  }
  if (!before)
    turns.push(...db.list('turns', "AND parent=? AND state='queued' ORDER BY seq LIMIT 16", taskId))
  const ids = Array.from(
    new Set(
      turns.flatMap((t) => [
        ...turnFiles(t),
        ...(t.trailGap?.reference ? [t.trailGap.reference] : []),
        ...(t.review?.coverage?.sources.map((s) => s.resourceId) ?? []),
        ...(t.verified
          ? (t.prerequisite?.proof?.inputs ?? [])
              .map((s) => s.resourceId)
              .filter((id) => canRead(db, taskId, id))
          : []),
      ]),
    ),
  )
  const resources = ids.length
    ? db.list('resources', 'AND id IN (SELECT value FROM json_each(?))', JSON.stringify(ids))
    : []
  // Older pages carry their own results. No relationship is inferred from clocks or names.
  const own = artifactsFor(
    db,
    taskId,
    turns.map((t) => t.id),
  )
  const recent = before
    ? []
    : db.list(
        'artifacts',
        "AND bucket='artifacts' AND parent=? ORDER BY touched DESC,seq DESC LIMIT 25",
        taskId,
      )
  const artifacts = [...new Map([...recent, ...own].map((a) => [a.id, a])).values()]
  return {
    task,
    turns,
    before: more ? page[0]!.seq : undefined,
    carry: before || task.outcome ? undefined : pendingFiles(db, task.id),
    followUps: before ? undefined : followUps(db, taskId),
    resources,
    artifacts,
    effects: db
      .list(
        'effects',
        "AND state IN ('issued','unknown','queued') AND json_extract(body,'$.taskId')=?",
        taskId,
      )
      .flatMap(({ id, name, target, turnId, created, state }) =>
        state === 'issued' || state === 'unknown' || state === 'queued'
          ? [{ id, name, target, turnId, created, state }]
          : [],
      ),
    cursor: db.cursor,
  }
}

// A new question or a queued revision doesn't erase older work.
export function pendingFiles(db: Store, taskId: string) {
  const pending: NonNullable<Item['carry']> = []
  for (const r of db.list('editTargets', "AND parent=? AND state='open' ORDER BY seq", taskId))
    if (r.detail)
      pending.push({
        kind: 'edit',
        reference: r.sourceId,
        turnId: r.turnId,
        detail: r.detail,
        translations: r.translations,
      })
  for (const r of db.list('outputTargets', "AND parent=? AND state='open' ORDER BY seq", taskId))
    pending.push({
      kind: 'output',
      reference: r.id,
      turnId: r.turnId,
      detail: outputDetail(r.target),
      translations: { en: { detail: outputDetail(r.target, 'en') } },
    })
  return pending.length ? pending : undefined
}

export function queueHead(db: Store, task: Task) {
  return db.list('turns', "AND parent=? AND state='queued' ORDER BY seq LIMIT 1", task.id)[0]
}
export function artifactsFor(db: Store, taskId: string, ids: string[]) {
  return ids.length
    ? db.list(
        'artifacts',
        "AND bucket='artifacts' AND parent=? AND id IN (SELECT artifact FROM cw_origins WHERE turn IN (SELECT value FROM json_each(?))) ORDER BY seq DESC",
        taskId,
        JSON.stringify(ids),
      )
    : []
}
export function originalTurn(db: Store, taskId: string, id: string) {
  const turn = db.require('turns', id)
  check(turn.taskId === taskId && turn.status !== 'removed', 'missing_turn', '原消息已不可用', 404)
  annotateTargets(db, turn)
  return {
    turn,
    artifacts: artifactsFor(db, taskId, [id]),
    resources: turnFiles(turn).map((id) => db.require('resources', id)),
  }
}
export function libraryPage(db: Store, taskId: string, category: 'files' | 'results', before: number) {
  check(Number.isSafeInteger(before) && before > 0, 'bad_page', '无效的分页位置', 400)
  db.require('tasks', taskId)
  const limit = 40
  if (category === 'files') {
    const rows = db.rows(
      'links',
      "AND parent=? AND state!='result' AND seq<? ORDER BY seq DESC LIMIT ?",
      taskId,
      before,
      limit + 1,
    )
    const files = rows.slice(0, limit).map((x) => db.require('resources', x.value.resourceId))
    return { files, artifacts: [], before: rows.length > limit ? rows[limit - 1]!.seq : undefined }
  }
  const rows = db.rows(
    'artifacts',
    'AND parent=? AND seq<? ORDER BY seq DESC LIMIT ?',
    taskId,
    before,
    limit + 1,
  )
  return {
    artifacts: rows.slice(0, limit).map((x) => x.value),
    files: [],
    before: rows.length > limit ? rows[limit - 1]!.seq : undefined,
  }
}
