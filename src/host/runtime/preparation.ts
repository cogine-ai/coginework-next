import {
  draftDeclarations,
  draftStatus,
  pendingDrafts,
  preparingFor,
  preparationClause,
} from '../files/prepared.ts'
import { defineTask, hookTask, type ToolHookCall } from '@earendil-works/pi-durable'
import type { Request, Turn } from '../../protocol/views.ts'
import { decision } from './bindings.ts'
import type { Work, Job } from '../work.ts'
import { correctionsOf } from '../../protocol/revisions.ts'
import { namedResults } from '../files/coediting.ts'

// The original input stays open in Pi. This child sleeps without a model,
// timer, or second conversation. Restart and cancellation are owned by Pi.
export const waitKey = 'cw.resume-preparation'
export const waitForAnswer = defineTask<
  {},
  { phase: 'park' } | { phase: 'resume' },
  { continue: string }
>({
  name: 'cw.wait-for-answer',
  version: 1,
  initial: () => ({ phase: 'park' }),
  phases: {
    park: (_task, runtime, ctx) =>
      runtime.commit(
        () => ({
          status: 'sleeping',
          signals: [decision.key(waitKey)],
          checkpoint: { phase: 'resume' },
        }),
        ctx,
      ),
    resume: async (_task, runtime, ctx) => {
      const answer = await runtime.readSignal(decision, waitKey, ctx)
      const value = answer?.kind === 'value' ? answer.value.answer : '尚未收到有效答复，请重新确认。'
      await runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'completed', result: { continue: value } } }),
        ctx,
      )
    },
  },
  abort: (_task, runtime, ctx) =>
    runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), ctx),
})
export function openPreparation(t: Turn) {
  return preparingFor(t)
}
export function decisionText(q: Request) {
  const chosen = q.responses?.map((row, i) => i + 1 + '. ' + row.join('、')).join('\n') ?? q.answer
  const basis = q.basis
  const changes = basis?.changed
  // refreshQuestion compares live files as the answer is recorded. Pinned
  // copies and files beyond its budget make no claim about the directory.
  const stable =
    q.answeredAt && q.preparation && !changes?.length && !basis?.more
      ? basis?.materials
          .filter((m) => m.policy === 'current')
          .slice(0, 8)
          .map((m) => m.name)
      : undefined
  const caution =
    (changes?.length
      ? '提问后资料有变化 ' +
        JSON.stringify(changes) +
        '。请重读、重新核算，若影响这项决定请用 ask_user 再确认。解释失效原因，只列仍然符合要求的选项。'
      : '') +
    (basis?.more ? '有部分资料未复验，行动前请核对最新内容。' : '') +
    (stable?.length
      ? '答复时已核对 ' + JSON.stringify(stable) + '，版本未变。可沿用已读内容，不必重复读取。'
      : '')
  return (
    '用户实际答复（依提问顺序）\n' +
    chosen +
    '\n仅确认所选事项，候选说明及计算仍需核对。' +
    caution +
    (q.preparation
      ? '准备记录是助手的草稿。请根据用户原始资料核对适用范围，再沿用有依据的部分。答复未确认草稿中的推测。' +
        '若用户要求把某个答案单独存为纯文本，未指定格式时只写答案本身，不加标题或标签。' +
        draftStatus(q)
      : '')
  )
}
// Some models use ask_user without the optional prepare argument. A
// concurrent instruction explicitly supplied by the person is itself a
// valid reason to keep the same input active, with read-only capabilities.
export function requestedPreparation(
  t: Turn,
  goal?: unknown,
  file?: unknown,
  files?: unknown,
): Request['preparation'] {
  if (t.synthesis) return
  const text = correctionsOf(t).at(-1)?.text ?? t.text
  if (
    /(?:等(?:待)?(?:我|用户)?(?:的)?(?:答复|回答|回复|选择|决定|确认)(?:的)?(?:期间|时候|同时|时)|(?:答复|回复|同意)前)[，, ]*(?:什么也不|不要|不用|无需|不许|禁止|别|暂停)|\b(?:do nothing|don't (?:do|start) anything) (?:until|while|before)\b/iu.test(
      text,
    )
  )
    return
  const allowed = (d: { name: string }) =>
    !t.prerequisite || !!t.prerequisite.independentDrafts?.includes(d.name)
  if ((!goal || typeof goal !== 'string') && Array.isArray(files) && files.length)
    goal = '准备已声明的独立草稿'
  if (typeof goal === 'string' && goal.trim()) {
    const drafts = draftDeclarations(goal, files, file)?.filter(allowed)
    return {
      goal: goal.trim(),
      file: drafts?.length === 1 ? drafts[0]!.name : undefined,
      history: [{ goal: goal.trim(), user: false, start: t.steps.length, drafts }],
    }
  }
  if (t.requests.some((q) => q.kind === 'question' && q.revision === t.revision)) return
  const clause = preparationClause(text)?.goal
  if (!clause) return
  let drafts
  try {
    drafts = draftDeclarations(clause)?.filter(allowed)
  } catch {
    /* Ambiguous user prose can still authorize read-only preparation. */
  }
  return { goal: clause, history: [{ goal: clause, user: true, start: t.steps.length, drafts }] }
}
export function prepareText(q: Request) {
  const p = q.preparation!
  const drafts = pendingDrafts(q)
  return (
    '原问题仍待答复。只做不依赖答案的准备。' +
    p.goal.trim().replace(/[。.!！]+$/u, '') +
    (drafts.length
      ? '。只可用 write_document 分别创建以下独立草稿，每份只保存一次，不填 target、artifactId 或 version。' +
        JSON.stringify(drafts.map((d) => ({ name: d.name, from: d.from, ready: !!d.artifactId })))
      : '。可先只读查证、整理材料。已知相对路径时直接用 read_material 的 source 读取') +
    '。只汇报要求的事项。涉及数量时先分清所需、实有和已失效的资料。按原文确认同一对象、范围和时点才可合并或抵扣，没有说明的可用量不能假设。' +
    '完成后简短说明准备结果，结束本次输出。主机会在用户回答后继续。无需再次提问，不可代选或执行外部操作。'
  )
}
export function continuation(t: Turn) {
  const q = t.requests.findLast((q) => (q.preparation || q.yielded) && q.revision === t.revision)
  if (q?.answer) return decisionText(q)
  if (q?.preparation && !q.preparation.parked) return prepareText(q)
}
// The model may have already asked its question in prose. If the user
// explicitly requested a pause, preserve that question without spending
// another generation asking for the same words in tool syntax.
export function directQuestion(t: Turn, reply: string) {
  if (
    t.synthesis ||
    t.status !== 'running' ||
    t.requests.some((q) => q.revision === t.revision && q.kind === 'question') ||
    t.actions?.length
  )
    return
  const request = correctionsOf(t).at(-1)?.text ?? t.text
  if (
    !/(?:先问我|请问我|等(?:待)?我(?:的)?(?:选|挑|决定|确认|答复|回复|回答|同意)|由我(?:选|决定|确认)|我(?:选定|选择|决定|确认|回复)后再|\bask me (?:first|to (?:pick|choose|decide|confirm))\b|\bwait for (?:my|me to) (?:choice|decision|confirmation|answer|approval|choose|confirm|decide)\b)/iu.test(
      request,
    ) ||
    /(?:别|不要|不用|无需|不必|不需要)(?:再|先)?(?:等|问|让)|(?:don't|do not|no need to) (?:wait|ask)/iu.test(
      request,
    )
  )
    return
  const message = reply.trim()
  if (!message || message.length > 3600 || /```/.test(message)) return
  const prompt = message
    .split(/\n\s*\n/u)
    .at(-1)!
    .trim()
  if (prompt.length > 600) return
  const asks =
    /[?？]$/u.test(prompt) &&
    /(?:哪|请(?:您|你)?(?:选|决定|回答|确认|告诉|指定)|是否|您(?:要|想|希望)|你(?:要|想|希望)|\b(?:which|what|when|where|who|should I|would you|do you|can you|could you)\b)/iu.test(
      prompt,
    )
  const awaits =
    /(?:请|等(?:待)?|需要)(?:您|你)?(?:先|直接|明确)?(?:回复|选择|选定|决定|确认|告诉我|告知|答复|提供|指定)|(?:您|你)(?:回复|选好|确定|确认|选定)后|(?:please )?(?:choose|pick|tell me|reply with|let me know)|awaiting your (?:answer|selection|choice)/iu.test(
      prompt,
    )
  if (!asks && !awaits) return
  return { prompt, detail: message.slice(0, -prompt.length).trim() }
}
export function awaitChoice() {
  return { kind: 'tasks' as const, tasks: [hookTask(waitForAnswer, {})] }
}
export function park(work: Work, job: Job, q: Request, summary: string) {
  let reminder = ''
  work.progress(job, (t) => {
    const item = t.requests.find((r) => r.id === q.id)
    if (!item?.preparation || item.answer) return
    const p = item.preparation
    const part = p.history.at(-1)!
    const drafts = part.drafts ?? []
    const missing = drafts.filter((d) => !d.artifactId).map((d) => d.name)
    // A model can stop after the first independent result. Give it one
    // chance to complete the others without reopening the original question.
    if (
      drafts.length > 1 &&
      missing.length &&
      !part.reminded &&
      !t.synthesis &&
      !t.steps.slice(part.start).some((s) => s.status === 'error')
    ) {
      part.reminded = true
      reminder =
        '原问题仍未作答。还没有写入的独立草稿有 ' +
        JSON.stringify(missing) +
        '。若依据齐备，分别用 write_document 完成这些草稿；其他文件勿重做。若缺依据，说明后等待。'
      return
    }
    part.summary = missing.length
      ? '尚未保存 ' +
        missing.join('、') +
        '。' +
        (t.steps
          .slice(part.start)
          .findLast((s) => s.status === 'error')
          ?.summary?.slice(0, 200) ?? '')
      : summary.slice(0, 3200)
    part.end = t.steps.length
    p.parked = true
  })
  return reminder ? { kind: 'continue' as const, continue: reminder } : awaitChoice()
}

const reads = new Set([
  'read_material',
  'workspace_files',
  'search_workspace',
  'recall',
  'calculate',
  'compare_lists',
  'read_skill',
  'find_skills',
  'find_methods',
  'mcp_call',
  'mcp_catalog',
  'mcp_read_many',
  'more_tools',
])
export function preparationTool(q: Request, name: string) {
  return reads.has(name) || (name === 'write_document' && pendingDrafts(q).length > 0)
}
export function canPrepare(work: Work, t: Turn, call: ToolHookCall, q: Request) {
  if (reads.has(call.name)) return true
  const a = call.arguments
  const draft = pendingDrafts(q).find((d) => d.name === a.name)
  // Only declared new local drafts may be created. No existing
  // edition, published file, or pending original can be replaced here.
  return (
    call.name === 'write_document' &&
    !!draft &&
    !draft.artifactId &&
    !/[/\\]/.test(draft.name) &&
    !a.artifactId &&
    !a.version &&
    !a.target &&
    !t.originals?.length &&
    !namedResults(work, t.taskId, draft.name).length
  )
}
