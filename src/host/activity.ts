import { englishDecisionTitle } from '../protocol/decisions.ts'
import type { Store } from './store.ts'
import type { Task } from '../protocol/views.ts'
import { activityPageSize, type ActiveTask, type ActivityPage } from '../protocol/activity.ts'
import { check } from './errors.ts'

// Derive this list from work state. No second job lifecycle and no
// chronological scan through every completed task on home refresh.
export const activityIndex = 'task_activity_v4'
export const activityPredicate = `bucket='tasks' AND json_extract(body,'$.archived')=0 AND (
 state IN ('waiting','running','unconfirmed','partial','pending') OR json_extract(body,'$.goal.state')='review'
 OR json_extract(body,'$.paused')=1)`
export const activitySql = `SELECT body,
   count(*) OVER() AS total,
   sum(state!='running') OVER() AS needs
 FROM items INDEXED BY ${activityIndex} WHERE ${activityPredicate}
 ORDER BY CASE state WHEN 'waiting' THEN 1 WHEN 'running' THEN 3 ELSE 2 END,
   touched ASC, seq ASC
 LIMIT ${activityPageSize} OFFSET ?`

// Older pinned tasks can crowd every recent completion off the global page.
// Read just the latest rows from the existing recency index in that case.
export function missingChanges(db: Store, page: { hasMore: boolean; tasks: Task[] }) {
  if (!page.hasMore || !page.tasks[0]?.pinned) return
  const seen = new Set(page.tasks.map((task) => task.id))
  const updates = db
    .list('tasks', 'ORDER BY touched DESC,seq DESC LIMIT ?', activityPageSize)
    .filter((t) => !seen.has(t.id) && !t.archived && !t.legacy)
    .map(({ id, title, updated, status, origin, completionCursor, followUpNotice, outcome }) => ({
      id,
      title,
      updated,
      status,
      origin,
      completionCursor,
      followUpNotice,
      outcome,
    }))
  return updates.length ? updates : undefined
}

function describe(db: Store, t: Task): ActiveTask {
  const base = { taskId: t.id, agentId: t.agentId, title: t.title, updated: t.updated }
  if (t.status === 'running') return { ...base, kind: 'running' }
  if (t.status === 'partial') {
    const pending = t.outcome?.remaining ?? []
    const files = pending.filter((r) => r.kind === 'edit' || r.kind === 'output')
    const first = files[0]
    return {
      ...base,
      kind: 'partial',
      detail: first?.detail ?? pending[0]?.detail,
      translations: {
        en: {
          detail: (first ?? pending[0])?.translations?.en?.detail,
          targets:
            files.length > 1
              ? files.slice(1, 5).map((r) => r.translations?.en?.detail ?? r.detail)
              : undefined,
        },
      },
      ...(first
        ? {
            targets: files.slice(1, 5).map((r) => r.detail),
            nextAction:
              first.kind === 'edit' &&
              t.outcome?.originals?.some((o) => o.sourceId === first.reference && o.artifactId)
                ? ('host' as const)
                : ('resume' as const),
          }
        : {}),
    }
  }
  if (t.status === 'pending')
    return {
      ...base,
      kind: 'pending',
      detail: t.outcome?.remaining.find((r) => r.kind === 'action')?.detail || '服务已收件排队',
    }
  if (t.status === 'unconfirmed')
    return { ...base, kind: 'reconcile', detail: '有外部操作尚未取得确定回执' }
  if (t.status === 'waiting' && t.active) {
    const turn = db.get('turns', t.active)
    const request = turn?.requests.find((q) => q.answer === undefined && q.revision === turn.revision)
    const english = request && englishDecisionTitle(request)
    return {
      ...base,
      kind: request?.kind ?? 'question',
      requestId: request?.id,
      ...(request?.decision ? { decision: request.decision } : {}),
      detail: request?.title.slice(0, 140),
      ...(english && {
        translations: { en: { detail: english.slice(0, 140) } },
      }),
      targets: [
        ...new Set(
          [
            ...(turn?.originals ?? []).map((o) => o.path ?? o.source?.path),
            ...(turn?.expected ?? []).map((o) => o.name),
            ...(request?.program?.outputs ?? []),
          ].filter((s): s is string => !!s),
        ),
      ].slice(0, 5),
    }
  }
  if (t.goal?.state === 'review')
    return { ...base, kind: 'review', detail: (t.goal.reason || t.goal.text).slice(0, 140) }
  return { ...base, kind: 'queue' }
}
export function activity(db: Store, offset = 0): ActivityPage {
  check(Number.isSafeInteger(offset) && offset >= 0, 'bad_page', '分页范围无效', 400)
  const entries = db.sql.prepare(activitySql).all(offset)
  // Another device may have resolved the whole last page.
  if (offset && !entries.length) return activity(db, 0)
  return {
    rows: entries.map((r) => describe(db, JSON.parse(String(r.body)))),
    offset,
    total: Number(entries[0]?.total ?? 0),
    needsInput: Number(entries[0]?.needs ?? 0),
  }
}
