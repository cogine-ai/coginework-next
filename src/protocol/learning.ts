export type LessonEvidence = { taskId: string; turnId: string; quote: string }
export type Lesson = {
  method: { id: string; revision: number; name: string }
  evidence: [LessonEvidence, LessonEvidence]
  scope: string
  project: string
  comparison?: { taskId: string; turnId: string }
  dismissed?: boolean
  saved?: number
}
export type SuggestedEdit = { before: string; after: string; sample: string; criterion: string }
export type Experiment = {
  sourceTask: string
  sourceTurn: string
  draft?: SuggestedEdit
  previous?: string
  proposed?: string
  reason?: string
}

// Literal sample fragments visible in the old answer only. An omission may
// be a paraphrase or the intended change, so present it for human review.
export function missingFragments({ draft, previous, proposed }: Experiment) {
  if (!draft || !previous || !proposed) return []
  const lost = new Set<string>()
  for (const chunk of draft.sample.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (/^\d+$/.test(chunk)) {
      const has = (s: string) => s.match(/\d+/g)?.includes(chunk)
      if (has(previous) && !has(proposed)) lost.add(chunk)
    } else {
      let start = -1
      for (let i = 0; i <= chunk.length - 2; i++) {
        const token = chunk.slice(i, i + 3)
        if (token.length === 3 && previous.includes(token) && !proposed.includes(token)) {
          if (start < 0) start = i
        } else if (start >= 0) {
          lost.add(chunk.slice(start, i + 2))
          start = -1
        }
      }
    }
    if (lost.size >= 4) break
  }
  return [...lost].slice(0, 4)
}
