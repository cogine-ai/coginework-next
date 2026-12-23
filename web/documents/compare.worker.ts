import { diffLines } from 'diff'

// Expensive edits must not block typing, stopping a run or painting a live reply.
self.onmessage = ({ data }: { data: { before: string; after: string } }) => {
  const changes = diffLines(data.before, data.after, { timeout: 600, maxEditLength: 4000 })
  self.postMessage(changes ?? null)
}
