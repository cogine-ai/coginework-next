import type { AssistantMessage } from '@earendil-works/pi-ai'
import type { Turn } from '../../protocol/views.ts'

// Pi 1.10 classifies provider failures by their stop message. Normalize the
// local template parser's specific failure to Pi's malformed response class.
// Pi owns the retry budget, partial reset, cancellation and restart journal.
const malformed = 'Provider stopped with: MALFORMED_RESPONSE (Ollama tool call)'
const mismatch =
  /^XML syntax error on line \d+: element <(function|parameter|tool_call)> closed by <\/(function|parameter|tool_call)>$/
const reads = new Set([
  'read_material',
  'workspace_files',
  'search_workspace',
  'recall',
  'find_assistants',
  'read_skill',
  'find_skills',
])

export function localQwen(model: { provider: string; id: string }) {
  return model.provider === 'ollama' && /^qwen3/i.test(model.id)
}

export function invalidCall(answer: AssistantMessage) {
  if (answer.stopReason !== 'error' || !localQwen({ provider: answer.provider, id: answer.model }))
    return false
  const match = mismatch.exec(answer.errorMessage ?? '')
  return !!match && match[1] !== match[2]
}

export function canRegenerate(turn: Turn) {
  return (
    turn.status === 'running' && !turn.requests.length && turn.steps.every((s) => reads.has(s.name))
  )
}

export const repairNote =
  '上次工具调用格式不完整，工具未运行。请重新生成一次有效的工具调用，只传必需的参数和用户明确的条件。已完成的步骤无需重复。'

export const callFailure = {
  retryable: malformed,
  review: '本地模型返回的工具调用不完整。请先核对已完成的操作和文件，再决定是否重试。',
}

export function explainFailure(message: string) {
  return message === malformed
    ? '本地模型没有生成完整的工具调用。可以重试，也可以换用支持工具调用的模型。'
    : message
}

// Recover declared arrays and the local model's unambiguous singleton
// category in read-only tool discovery. Pi validates the result as usual.
// Never coerce a scalar for tools that can change state.
export function decodeLists(args: Record<string, unknown>, schema: object | undefined, tool?: string) {
  if (
    !schema ||
    !('properties' in schema) ||
    !schema.properties ||
    typeof schema.properties !== 'object'
  )
    return
  for (const [key, value] of Object.entries(args)) {
    if (typeof value !== 'string' || value.length > 256000 || !value.trimStart().startsWith('['))
      continue
    const field = (schema.properties as Record<string, { type?: unknown }>)[key]
    const group = tool === 'more_tools' && key === 'group' && !!field
    if (!group && field?.type !== 'array') continue
    try {
      // A Qwen template can stop after the last complete calculation object.
      // Only for this pure calculator can we restore the final list delimiter.
      const missingEnd = tool === 'calculate' && key === 'items' && value.trimEnd().endsWith('}')
      const parsed: unknown = JSON.parse(missingEnd ? value + ']' : value)
      if (!Array.isArray(parsed)) continue
      if (group) {
        if (parsed.length === 1 && typeof parsed[0] === 'string') args[key] = parsed[0]
      } else args[key] = parsed
    } catch {
      /* The normal argument validation reports malformed data. */
    }
  }
}
