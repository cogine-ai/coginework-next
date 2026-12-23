import { tr } from '../i18n/workspace.ts'
import type { Home, Request, Turn } from '../../src/protocol/views.ts'
import { openQuestion } from '../../src/protocol/decisions.ts'
import { read, save, scope } from './drafts.ts'

export type ReplyDraft = { selected: string[]; text: string }
export type Returned = { id: string; title: string; text: string }
export function replyKey(home: Home, turn: Turn, q: Request) {
  return [scope(home), 'reply', turn.taskId, turn.id, turn.attempt, q.id, q.revision].join('.')
}
function returnedKey(home: Home, task: string) {
  return [scope(home), 'returned', task].join('.')
}
function format(q: Request, drafts: ReplyDraft[]) {
  if (!Array.isArray(drafts)) return ''
  return drafts
    .map((draft, i) => {
      if (!draft || !Array.isArray(draft.selected) || typeof draft.text !== 'string') return ''
      const content = [...draft.selected, ...(draft.text.trim() ? [draft.text] : [])].join(tr('、'))
      const label = q.fields?.[i]?.prompt
      return content && label ? label + ' · ' + content : content
    })
    .filter(Boolean)
    .join('\n')
}

// Preserve the original attempt and question. A retried run never receives
// the text as its answer. It stays local until the user explicitly adds it.
export function returnedReplies(tab: Storage, home: Home, task: string, turns: Turn[]) {
  const key = returnedKey(home, task)
  const pending = new Map(read<Returned[]>(tab, key, []).map((v) => [v.id, v]))
  const moved: string[] = []
  for (const turn of turns) {
    if (turn.taskId !== task) continue
    for (const q of turn.requests) {
      if (q.kind !== 'question' || openQuestion(q, turn.revision, turn.status)) continue
      const id = replyKey(home, turn, q)
      const drafts = read<ReplyDraft[] | undefined>(tab, id, undefined)
      if (q.answer !== undefined) {
        if (drafts) save(tab, id, null)
        if (pending.delete(id)) moved.push(id)
        continue
      }
      if (!drafts) continue
      const text = format(q, drafts)
      if (text) pending.set(id, { id, title: q.title, text })
      moved.push(id)
    }
  }
  const values = [...pending.values()]
  if (moved.length && save(tab, key, values.length ? values : null))
    for (const id of moved) save(tab, id, null)
  return values
}
export function discardReply(tab: Storage, home: Home, task: string, id: string) {
  const key = returnedKey(home, task)
  const remaining = read<Returned[]>(tab, key, []).filter((v) => v.id !== id)
  save(tab, key, remaining.length ? remaining : null)
  save(tab, id, null)
}
