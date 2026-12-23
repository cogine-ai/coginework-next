// One contract for the composer, the assistant and the host. Passing the name
// check alone never grants disk access. The host checks the bytes and path too.
export const originalLimit = 512 * 1024
export function textDocument(name: string) {
  return /\.(?:md|txt|csv|tsv|html?|json|geojson|jsonl|ya?ml|xml|log|css|js|ts|jsx|tsx|py)$/i.test(name)
}
type Candidate = { name: string; size: number; path?: string; rootId?: string }
export const sizeProblem = '原件超过 512 KB 的写回上限。'
const snapshotProblem = '这是上传的快照，尚未连接原文件。'
const formatProblem = '此格式目前不支持写回。'
export const encodingProblem = '原件需要 UTF-8 文本才能写回。'
export const newlineProblem = '原件含混合换行，不能可靠写回。'

const originalProblems = new Map([
  [snapshotProblem, 'This upload is a snapshot. The original file isn’t connected yet.'],
  [formatProblem, 'This file format doesn’t support saving changes to the original.'],
  [sizeProblem, 'The original exceeds the 512 KB limit for saving changes.'],
  [encodingProblem, 'The original needs to be UTF-8 text to save changes.'],
  [newlineProblem, 'The original has mixed line endings. Changes can’t be saved reliably.'],
])
export function englishOriginalProblem(reason: string) {
  return originalProblems.get(reason) ?? reason
}

export function originalProblem(file: Candidate) {
  if (!file.path || !file.rootId) return snapshotProblem
  if (!textDocument(file.name)) return formatProblem
  if (file.size > originalLimit) return sizeProblem
}
export function originalCandidate(file: Candidate) {
  return originalProblem(file) === undefined
}
