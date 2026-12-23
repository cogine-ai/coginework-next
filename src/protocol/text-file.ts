// One contract for the composer, the assistant and the host. Passing the name
// check alone never grants disk access. The host checks the bytes and path too.
export const originalLimit = 512 * 1024
export function textDocument(name: string) {
  return /\.(?:md|txt|csv|tsv|html?|json|geojson|jsonl|ya?ml|xml|log|css|js|ts|jsx|tsx|py)$/i.test(name)
}
type Candidate = { name: string; size: number; path?: string; rootId?: string }
export const sizeProblem = '原件超过 512 KB 的写回上限。'
export function originalProblem(file: Candidate) {
  if (!file.path || !file.rootId) return '这是上传的快照，尚未连接原文件。'
  if (!textDocument(file.name)) return '此格式目前不支持写回。'
  if (file.size > originalLimit) return sizeProblem
}
export function originalCandidate(file: Candidate) {
  return originalProblem(file) === undefined
}
