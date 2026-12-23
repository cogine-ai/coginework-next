import { requestLabel } from '../../src/protocol/decisions.ts'
import {
  activityDetail,
  deliveryLabel,
  remainingDetail,
  activityTargets,
  stateLabel,
} from '../i18n/receipts.ts'
import { tr } from '../i18n/workspace.ts'
import type { Home, Task } from '../../src/protocol/views.ts'

type Status = {
  title: string
  status: Task['status']
  outcome?: Task['outcome']
  request?: string
  recipient?: string
  detail?: string
  scheduled?: boolean
  completionCursor?: number
  followUpNotice?: Task['followUpNotice']
  updated: number
}
export type Notice = { taskId: string; title: string; body: string }

// Keep the last observed request, even when it leaves the first page of
// activity. A new question in the same waiting turn deserves its own alert.
export function taskNotifications() {
  const known = new Map<string, Status>()
  let started = false,
    latest = 0
  let cursor: number | undefined
  return (
    home: Pick<Home, 'tasks' | 'activity' | 'recentChanges'> &
      Partial<Pick<Home, 'cursor' | 'access' | 'device'>>,
  ) => {
    if (cursor !== undefined && home.cursor !== undefined && home.cursor < cursor) return []
    const next = new Map<string, Status>()
    for (const task of [
      ...home.tasks.filter((t) => !t.archived && !t.legacy),
      ...(home.recentChanges ?? []),
    ]) {
      next.set(task.id, {
        title: task.title,
        status: task.status,
        outcome: task.outcome,
        updated: task.updated,
        scheduled: task.origin === 'schedule',
        completionCursor: task.completionCursor,
        followUpNotice: task.followUpNotice,
      })
    }
    for (const row of home.activity?.rows ?? []) {
      const status = row.kind === 'running' ? 'running' : row.requestId ? 'waiting' : undefined
      const targets = activityTargets(row)
      if (status)
        next.set(row.taskId, {
          status,
          request: row.requestId,
          detail: targets?.length
            ? [activityDetail(row), ...targets].filter(Boolean).join(' · ')
            : undefined,
          // Compare canonical roles, so a locale change cannot trigger a second notification.
          recipient: row.requestId
            ? requestLabel({ access: home.access ?? 'owner', device: home.device }, row)
            : undefined,
          updated: row.updated,
          title: row.title,
        })
    }
    const notices: Notice[] = []
    let newest = latest
    for (const [taskId, entry] of next) {
      const last = known.get(taskId)
      newest = Math.max(newest, entry.updated)
      if (entry.status === 'waiting' && !entry.request && last?.status === 'waiting') {
        entry.request = last.request
        entry.recipient = last.recipient
      }
      known.delete(taskId)
      known.set(taskId, entry)
      if (!started) continue
      const waiting =
        entry.status === 'waiting' &&
        (last
          ? last.status !== 'waiting' ||
            (!!entry.request && (last.request !== entry.request || last.recipient !== entry.recipient))
          : entry.updated >= latest)
      // A whole background run can fit between two snapshots. Use its
      // commit, not a changed title, timestamp or a refresh of the same task.
      const justFinished =
        cursor !== undefined &&
        home.cursor !== undefined &&
        entry.completionCursor !== undefined &&
        entry.completionCursor > cursor &&
        entry.completionCursor <= home.cursor
      const finished =
        ['done', 'pending', 'unconfirmed', 'not_applied', 'partial', 'review'].includes(entry.status) &&
        (justFinished ||
          last?.status === 'waiting' ||
          last?.status === 'running' ||
          (!last && entry.scheduled && entry.updated > latest))
      const failed =
        entry.status === 'failed' &&
        (justFinished || last?.status === 'running' || last?.status === 'waiting')
      const notice = entry.followUpNotice
      if (
        notice &&
        notice.version !== last?.followUpNotice?.version &&
        (cursor === undefined ? !!last : notice.cursor > cursor) &&
        !waiting &&
        !failed
      ) {
        notices.push({
          taskId,
          title: stateLabel(notice.title),
          body: notice.parts
            ? notice.parts.target + ' · ' + stateLabel(notice.parts.message)
            : notice.detail,
        })
        continue
      }
      const outstanding = entry.outcome?.remaining.find((r) => r.kind === 'edit' || r.kind === 'output')
      if (waiting || finished || failed)
        notices.push({
          taskId,
          title: waiting
            ? entry.recipient
              ? stateLabel(entry.recipient)
              : home.access && home.access !== 'owner'
                ? tr('请在主机查看待办')
                : tr('需要你回复')
            : (deliveryLabel(entry) ??
              (entry.outcome?.state === 'replied'
                ? tr('助手已回复')
                : finished
                  ? tr('工作已完成')
                  : tr('工作未完成'))),
          body:
            home.access && home.access !== 'owner' && (entry.detail || outstanding)
              ? (entry.title + ' · ' + (entry.detail ?? remainingDetail(outstanding!))).slice(0, 240)
              : entry.title,
        })
    }
    while (known.size > 512) known.delete(known.keys().next().value!)
    started = true
    latest = newest
    cursor = home.cursor ?? cursor
    return notices
  }
}
