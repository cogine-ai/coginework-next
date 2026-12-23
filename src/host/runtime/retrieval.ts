import type { Message } from '@earendil-works/pi-ai'
import type { Turn } from '../../protocol/views.ts'
import { deliveryTarget, deliverables } from '../../protocol/delivery.ts'
import { digest } from '../store.ts'
import { correctionText, turnFiles } from '../../protocol/revisions.ts'
import { traceIssue } from './trail.ts'
import { lengthGuidance, replyLimit } from './answer.ts'

const lookups = new Set([
  'read_material',
  'workspace_files',
  'search_workspace',
  'research_page',
  'recall',
])
export const maxRounds = 24
type Synthesis = NonNullable<Turn['synthesis']>

// Only stop immediately for an unambiguous, closed loop. Work from small
// complete excerpts already delivered to this model, not directory listings.
function closedLoop(turn: Turn, recent: Turn['steps']) {
  if (!recent.at(-1)?.reading || !recent.every((step) => lookups.has(step.name))) return
  const pages = new Map<string, { name: string; text: string }>()
  let root: string | undefined
  for (const step of recent) {
    const r = step.reading?.resource
    if (
      !r ||
      !r.mime.startsWith('text/') ||
      step.status !== 'done' ||
      step.summary.length >= 260 ||
      step.reading?.point.offset !== 0
    )
      continue
    if (root && r.rootId !== root) return
    root = r.rootId
    const name = r.path ?? r.name
    pages.set(name, { name, text: step.summary })
  }
  if (!pages.size) return
  const issue = traceIssue(
    [{ text: turn.text }, { text: correctionText(turn) }],
    [...pages.values()],
    [],
    true,
  )
  return issue?.cycle ? issue.detail : undefined
}

// Count provider rounds, not individual calls in a parallel batch. Use actual
// outputs: changing a keyword/offset that returns the same page isn't progress.
// A write, user decision, new requirement or nonlocal tool starts a new run.
export function readingRun(turn: Turn, messages: readonly Message[]) {
  // Even alternating reads and writes can run out the conversation budget.
  // Reserve a final answer, one repair and the terminal provider response.
  if (turn.steps.length >= maxRounds - 3) {
    const all = new Set(turn.steps.map((step) => step.id))
    let rounds = 0
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!
      if (m.role === 'user') break
      if (m.role === 'assistant' && m.content.some((p) => p.type === 'toolCall' && all.has(p.id)))
        rounds++
    }
    if (rounds >= maxRounds - 3) {
      const finish: Synthesis = {
        reason: 'rounds',
        batches: rounds,
        reads: turn.steps.filter((s) => lookups.has(s.name)).length,
      }
      return { finish, nudge: true }
    }
  }
  const recent = turn.steps.slice(turn.revisedAfterStep ?? 0)
  const ids = new Set(recent.map((step) => step.id))
  const batches: string[][] = []
  let group: string[] = []
  let chars = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role === 'user') break
    if (message.role === 'assistant') {
      if (group.length) batches.push(group)
      group = []
    } else if (message.role === 'toolResult') {
      if (!lookups.has(message.toolName) || !ids.has(message.toolCallId)) break
      const text = message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
      chars += text.length
      group.push(message.isError ? '' : digest(text))
    }
  }
  const seen = new Set<string>()
  let idle = 0,
    reads = 0
  for (const batch of batches.reverse()) {
    reads += batch.length
    const prior = seen.size
    for (const key of batch) if (key) seen.add(key)
    idle = prior === seen.size ? idle + 1 : 0
  }
  const n = batches.length
  // Give the model room to write before the 24-round hard stop. An occasional
  // repeat is useful for orientation. A large first batch is still one round.
  // Fresh immutable pages are progress, even at the previous soft limit.
  // A finite set of supplied inputs can still close early for an explicit
  // output. The turn budget above also bounds an endless stream of new paths.
  const opened = new Set(
    recent.flatMap((step) =>
      step.status === 'done' && step.reading ? [step.reading.resource.id] : [],
    ),
  )
  const supplied = turnFiles(turn)
  const readyToWrite =
    deliveryTarget(turn) &&
    supplied.length > 0 &&
    supplied.every((id) => opened.has(id)) &&
    opened.size === supplied.length &&
    !recent.some((s) => s.name === 'workspace_files' || s.name === 'search_workspace')
  const atBudget = n >= 8 || (n >= 5 && (reads >= 18 || chars >= 32000))
  const detail = n ? closedLoop(turn, recent) : undefined
  const reason = detail
    ? 'cycle'
    : n >= 3 && idle >= 2
      ? 'repeated'
      : atBudget && (!opened.size || readyToWrite) && !recent.some((s) => s.lookup)
        ? 'budget'
        : undefined
  const finish: Synthesis | undefined = reason && {
    reason,
    batches: n,
    reads,
    ...(detail ? { detail } : {}),
  }
  return {
    finish,
    nudge: n === 3 || idle > 0 || (n >= 8 && n % 5 === 0),
    duplicate: idle > 0 && !!recent.at(-1)?.reading,
  }
}

// The standing instruction stays in the system prompt. A fresh observation
// belongs with the latest tool result, never ahead of the entire transcript.
// Clone only that result. The Durable event and the user's words stay intact.
export function noteProgress(messages: Message[], duplicate?: boolean) {
  const latest = messages.at(-1)
  if (latest?.role !== 'toolResult' || !lookups.has(latest.toolName)) return false
  const text = duplicate ? '主机记录 · 此页刚刚读过。' : '主机记录 · 已连续查阅多份材料。'
  messages[messages.length - 1] = { ...latest, content: [...latest.content, { type: 'text', text }] }
  return true
}

export function nudge(duplicate?: boolean) {
  return (
    (duplicate ? '刚读过同一页。workspace_files 的 file 和 read_material 均返回原文，任选其一。' : '') +
    '检查原问题还缺哪些依据。若有未读的下一条线索，请直接补查，直到能交付或确实受阻。避免原样重复。'
  )
}

export function writingNote(turn: Turn) {
  const files = new Set<string>()
  for (const step of turn.steps) {
    if (!step.reading || step.status !== 'done') continue
    const { resource } = step.reading
    files.add(resource.path ?? resource.name)
  }
  const target = deliveryTarget(turn)
  const limit = !target && replyLimit(turn)
  return [
    turn.synthesis?.reason === 'cycle'
      ? turn.synthesis.detail + ' 请指出循环位置和所缺依据。不要猜测或反复查询。'
      : turn.synthesis?.reason === 'blocked'
        ? '多次写入条件均未满足。说明未发送的对象和具体原因，切勿声称完成。'
        : turn.synthesis?.reason === 'polling'
          ? '连续查询没有新进展。说明已办与仍待确认的对象，勿声称全部完成。'
          : turn.synthesis?.reason === 'rounds'
            ? '本轮剩余次数有限。先报告已有成果、受阻原因和未完成的项目，切勿把未完成的工作说成成功。'
            : '本轮检索结束。用已有证据交付可核对的结论，说明尚缺依据的项目。不要再次搜索或猜测。',
    target ? '交付要求仍然有效。' + deliverables[target].hint : '现在直接答复。',
    files.size
      ? '引用时照抄实际读取的相对路径或文件名，不加目录编号。' +
        JSON.stringify([...files].slice(-24)).slice(0, 2400)
      : '',
    limit ? lengthGuidance(limit) : '',
  ]
    .filter(Boolean)
    .join('\n')
}

export function writingOnly(turn: Turn) {
  if (turn.synthesis?.reason === 'blocked' || turn.synthesis?.reason === 'polling') return true
  if (turn.answerRepair || turn.synthesis?.reason === 'requested') return true
  if (!turn.synthesis || deliveryTarget(turn)) return false
  if (turn.synthesis.reason === 'rounds') return true
  if (
    turn.goal ||
    turn.method ||
    turn.skill ||
    turn.sources?.length ||
    turn.steps.some((s) => !lookups.has(s.name))
  )
    return false
  // Structured requirements are optional. Keep action tools for a plain
  // request to make or change something, while still closing local lookups.
  const input = turn.text + '\n' + correctionText(turn)
  const file =
    /(?:保存|生成|创建|输出为|导出|制作|写入|写一份|整理成|\b(?:write|create|save|export|edit)\b)/i
  const action =
    /(?:^|请|帮我|再|并|后|然后|直接|[，。\s])(?:提交|派发|发送|更新|修改|send|update|publish)/i
  return !file.test(input) && !action.test(input)
}

// After several unconfirmed clicks on this exact edition, inspect the
// source or report the gap. A read, edit, success, or new requirement
// resets the run. Do not retire other tools or interrupt a working sequence.
export function pauseTrials(turn: Turn) {
  const recent = turn.steps.slice(Math.max(turn.revisedAfterStep ?? 0, turn.steps.length - 5))
  const latest = recent.at(-1)?.pageProbe
  if (!latest) return false
  if (turn.pageFailures?.some((f) => f.retry?.resourceId === latest.edition)) return true
  if (recent.length < 3) return false
  const same = (s: Turn['steps'][number]) => s.pageProbe?.edition === latest.edition
  return (
    (recent.length === 5 && recent.every(same)) ||
    recent.slice(-3).every((s) => same(s) && s.pageProbe?.evidence === latest.evidence)
  )
}

export function canUse(turn: Turn, tool: string) {
  if (tool === 'try_page' && pauseTrials(turn)) return false
  if (writingOnly(turn)) return false
  return !turn.synthesis || !lookups.has(tool)
}
