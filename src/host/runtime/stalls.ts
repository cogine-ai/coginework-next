import type { ToolHookCall } from '@earendil-works/pi-durable'
import type { Turn, Step } from '../../protocol/views.ts'
import { originalProblem } from '../../protocol/text-file.ts'
import { digest, stable } from '../store.ts'
import { turnFiles, correctionsOf } from '../../protocol/revisions.ts'

// Only an identical, deterministic failure with the same evidence is idle.
// Calls that could have been issued use the effect ledger instead.
const tracked = new Set([
  'run_skill',
  'read_skill',
  'find_skills',
  'write_document',
  'edit_document',
  'analyze_table',
  'select_rows',
  'summarize_table',
  'fill_pdf',
  'record_decisions',
  'compare_states',
  'check_delivery',
  'save_method',
  'plan_recurring',
  'plan_once',
  'remember_preference',
])
// Only canonicalize equivalent, unambiguous references. Distinct fragments,
// body text, files, input versions and human answers must stay independent.
function identity(turn: Turn, call: ToolHookCall) {
  const args = call.arguments
  if ((call.name !== 'write_document' && call.name !== 'edit_document') || args.artifactId) return args
  const ref = args.target ?? args.name
  if (typeof ref !== 'string' || !ref) return args
  const candidates = turn.originals?.filter(
    (o) => o.source && [o.source.path, o.source.id, o.source.name].includes(ref),
  )
  if (candidates?.length !== 1) return args
  const source = candidates[0]!.source!
  if (args.name && args.name !== source.name && args.name !== source.path) return args
  if (!args.target && call.name === 'edit_document') return args
  return { ...args, target: source.id, ...(args.name ? { name: source.name } : {}) }
}
// Changing a patch, tool or spelling of a path cannot make an unsupported
// snapshot writable. A copy without a target remains a different operation.
function blockedSource(turn: Turn, call: ToolHookCall) {
  if (call.name !== 'edit_document' && call.name !== 'write_document') return
  const { name, target, artifactId } = call.arguments
  if (artifactId) return
  const ref = target ?? (typeof name === 'string' && name.includes('/') ? name : undefined)
  if (!ref || typeof ref !== 'string') return
  const matches = (turn.originals ?? []).flatMap((o) => {
    const read = turn.steps.findLast(
      (s) =>
        s.status === 'done' &&
        s.reading &&
        s.reading.resource.path === o.path &&
        (!o.rootId || o.rootId === s.reading.resource.rootId),
    )?.reading?.resource
    const file = read ?? o.source
    if (
      !file ||
      ![file.id, file.path, file.name].includes(ref) ||
      (name && name !== file.name && name !== file.path)
    )
      return []
    return [
      { file, issue: originalProblem(file) ?? (file.id === o.source?.id ? o.unavailable : undefined) },
    ]
  })
  if (matches.length === 1 && matches[0]!.issue) return matches[0]
}
function fingerprint(turn: Turn, call: ToolHookCall) {
  if (!tracked.has(call.name)) return
  const unsupported = blockedSource(turn, call)
  if (unsupported)
    return digest(
      stable([
        'original',
        unsupported.file.id,
        unsupported.issue,
        turn.attempt,
        turn.revision,
        turn.requests.filter((q) => q.answer).map((q) => q.id),
      ]),
    )
  const inputs = new Set([...turnFiles(turn), ...(turn.mounted ?? []).map((f) => f.id)])
  const changes: string[] = []
  for (const s of turn.steps.slice(turn.revisedAfterStep ?? 0)) {
    if (s.status !== 'done') continue
    if (s.reading) inputs.add(s.reading.resource.id)
    else if (
      !['read_skill', 'find_skills', 'search_workspace', 'workspace_files', 'recall'].includes(s.name)
    )
      changes.push(s.id)
  }
  return digest(
    stable([
      call.name,
      identity(turn, call),
      turn.attempt,
      turn.revision,
      turn.skill?.version,
      [...inputs].sort(),
      changes,
      turn.requests.filter((q) => q.answer).map((q) => q.id),
    ]),
  )
}

export function repeat(turn: Turn, call: ToolHookCall) {
  const request = fingerprint(turn, call)
  if (!request) return
  return turn.steps.findLast((s) => s.failure?.request === request)?.failure
}

export function failedAttempt(turn: Turn, call: ToolHookCall, summary: string): Step['failure'] {
  if (
    !summary ||
    /\b(?:408|429|50[0234]|timeout|network|ECONNRESET)\b|暂时|超时|稍后|网络|限流|服务不可用|用户未允许|上次操作仍待核对/iu.test(
      summary,
    )
  )
    return
  const request = fingerprint(turn, call)
  if (!request) return
  const reason = digest(summary)
  const prior = turn.steps.findLast((s) => s.id !== call.id && s.failure?.request === request)?.failure
  return { request, reason, count: prior?.reason === reason ? prior.count + 1 : 1 }
}
export function obstacle(turn: Turn) {
  const latest = turn.steps.at(-1)
  if (!latest?.failure || latest.failure.count < 2 || latest.status !== 'error') return
  return (
    latest.summary +
    '。相同条件已失败两次。请改用不同参数，先补读缺少的材料，或明确指出需要用户提供什么。不要重复同一调用。'
  )
}

// The author may propose a concrete action in prose but never put it in
// front of the person. This is only a request for clarification from the
// author. A model's words can never create or grant a permission.
export function proposedInProse(turn: Turn, reply: string) {
  const latest = turn.steps.at(-1)
  if (
    latest?.name !== 'mcp_call' ||
    latest.status !== 'done' ||
    latest.writableReadAt !== turn.revision ||
    turn.actions?.length ||
    turn.requests.some((q) => q.kind === 'permission' || !q.answer) ||
    turn.recovery
  )
    return false
  const request = correctionsOf(turn).at(-1)?.text || turn.text
  if (
    /(?:只(?:查|读|看|需查询)|仅(?:查|需查询|查看)|先不|暂不|不要|不得|别(?:先|动|改|写|提交)|不允许|方案|草稿|演示|模拟|待我|等我|问我|\b(?:do not|don't|read[ -]only|plan only|dry[ -]run|wait for me|ask me)\b)/iu.test(
      request,
    )
  )
    return false
  return (
    /(?:改为|改成|更新|修改|移到|移至|调整|写入|登记|提交|发送|执行|办理|新增|创建|删除|取消|同步|\b(?:move|change|update|submit|create|send|write|delete|cancel)\b)/iu.test(
      request,
    ) &&
    /(?:请(?:您|你)?(?:确认|授权|允许|批准)(?:我|一下)?(?:是否|可以|能否|要不要)?(?:执行|继续|提交|写入|变更|操作|修改|更新|发送)|是否(?:确认|同意|允许|授权|批准)(?:我|继续)?(?:执行|提交|写入|变更|操作|修改|更新|发送)|\b(?:please (?:confirm|authorize|approve)(?: whether)?(?: to)? (?:proceed|submit|the (?:change|update|write|operation))|(?:shall|may|can) I (?:proceed|submit|apply))\b)[^。！\n]{0,80}[。？?!！.*\s]*$/iu.test(
      reply.trim().slice(-280),
    )
  )
}
