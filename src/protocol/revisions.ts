import type { Turn, Correction } from './views.ts'

/** Earlier receipts remain in order when a new instruction arrives.
 * These entries are scoped to one turn, never to a task or an assistant. */
export function correctionsOf(turn: Pick<Turn, 'correction' | 'previousCorrections'>): Correction[] {
  if (!turn.correction) return []
  return [...(turn.previousCorrections ?? []), turn.correction]
}

/** Attachment numbers are stable for the lifetime of the turn. Re-selecting
 * an immutable file refers to the same number. Same-named versions differ. */
export function turnFiles(turn: Pick<Turn, 'files' | 'correction' | 'previousCorrections'>) {
  if (!turn.correction) return turn.files
  return [...new Set([...turn.files, ...correctionsOf(turn).flatMap((c) => c.files ?? [])])]
}

/** A retry or a revised instruction starts a fresh set of reader assignments. */
export function currentDelegations(turn: Pick<Turn, 'delegations' | 'attempt' | 'revision'>) {
  return (turn.delegations ?? []).filter(
    (d) => d.attempt === turn.attempt && d.revision === turn.revision,
  )
}

export function correctionText(turn: Pick<Turn, 'correction' | 'previousCorrections'>) {
  return correctionsOf(turn)
    .map((c) => c.text)
    .join('\n')
}
