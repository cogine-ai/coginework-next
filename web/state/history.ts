import { turnFiles } from '../../src/protocol/revisions.ts'
import type { Item } from '../../src/protocol/views.ts'

// Only retain earlier pages that the reader has asked for. New turns push the
// leading rows out of the live window. Keep this prefix, never stale queue entries.
export type Page = Pick<Item, 'before' | 'turns' | 'resources' | 'artifacts'>
export function joinHead(loaded: Page[], old: Page, head: Page, reading: boolean): Page[] {
  if (!reading && !loaded.length) return loaded
  const first = head.turns[0]
  if (!first || old.turns[0]?.id === first.id) return loaded
  const overlap = old.turns.findIndex((row) => row.id === first.id)
  // The device missed an entire window. Starting from head lets the next
  // request page across the gap, without pretending disconnected ranges touch.
  if (overlap < 0) return []
  const prefix = old.turns.slice(0, overlap).filter((t) => t.status !== 'queued')
  if (!prefix.length) return loaded
  const ids = new Set(prefix.flatMap(turnFiles))
  const resources = old.resources.filter((r) => ids.has(r.id))
  const turnIds = new Set(prefix.map((t) => t.id))
  const artifacts = old.artifacts.filter((a) =>
    a.editions.some((e) => e.turnId && turnIds.has(e.turnId)),
  )
  const tail = loaded.at(-1)
  if (tail && tail.turns.length + prefix.length <= 50) {
    return [
      ...loaded.slice(0, -1),
      {
        before: tail.before,
        turns: [...tail.turns, ...prefix],
        resources: [...tail.resources, ...resources],
        artifacts: [...tail.artifacts, ...artifacts],
      },
    ]
  }
  return [...loaded, { before: old.before, turns: prefix, resources, artifacts }]
}
