import { decisions } from './runtime/records.ts'
import { unfinishedLookup } from './runtime/lookup.ts'
import { statSync } from 'node:fs'
import { scoped } from './files/resources.ts'
import type { Store } from './store.ts'
import type { Turn } from '../protocol/views.ts'
import { correctionText, correctionsOf } from '../protocol/revisions.ts'
import { check } from './errors.ts'

// An explicit continuation is a compare-and-set, including across devices.
// A normal follow-up may queue and binds to its predecessor on admission.
export function preceding(db: Store, taskId: string) {
  return db.list(
    'turns',
    "AND parent=? AND state IN ('done','failed','stopped') ORDER BY seq DESC LIMIT 1",
    taskId,
  )[0]
}
export function checkParent(db: Store, taskId: string, id: string) {
  const task = db.require('tasks', taskId)
  check(
    !task.active && !task.paused && preceding(db, taskId)?.id === id,
    'changed_turn',
    '任务已有新进展，请核对最近一轮后再继续。',
  )
}
// A new instruction can invalidate an old exception even when it never
// mentions the affected object. Keep both versions only for relative work.
export function changeIntent(turn: Turn) {
  const text = [turn.text, ...correctionsOf(turn).map((c) => c.text)].join('\n')
  if (
    /只(?:看|按|要)(?:当前|最新|现在)|(?:不要|无需|不用)(?:再)?(?:对比|比较|列出变化)|current only|do not compare/iu.test(
      text,
    )
  )
    return
  if (
    !/相对|相较|对比|比较|相比|变化|改变|变动|变了|变为|转为|改了|换人|不同|差异|\b(?:changes?|changed|compared?|difference[s]?)\b/iu.test(
      text,
    )
  )
    return
  // "Supplement the explanation with a comparison" and replacing a heading
  // are ordinary editing. Reserve a record comparison for a relative change.
  if (
    !/相较|相对|相比|之前|上[次一回轮版]|新旧|前后|变了|变更|变动|换人|整份|整张|变化的|(?:谁|哪些|什么|列出?|报告|对比).{0,14}(?:变化|不同|改变|差异)|\b(?:previous|before|prior|earlier|last|what changed|(?:show|list|report|which)\b.{0,32}\b(?:changes?|differences?|changed))\b/iu.test(
      text,
    )
  )
    return
  const edits = [
    ...text.matchAll(
      /(?:并非|而非|并不是?|不(?:是|再)?|没有|并未|未)?(?:整(?:份|张|体)?|完全|全部)?(?:取代|替代|替换|作废|覆盖|补充|追加|增补)|\b(?:(?:not|no|without|rather than|instead of)(?: an?)? )?(?:replac(?:e[ds]?|ing|ement)|supersed(?:e[ds]?|ing)|amend(?:s|ed|ment)?|supplement(?:s|ed)?)\b/giu,
    ),
  ]
  // A negative qualification does not erase the positive instruction
  // before it ("supplement, not a replacement"). Never invert a lone veto.
  let selected: 'amend' | 'replace' | undefined
  for (const [edit] of edits) {
    const relation = /补充|追加|增补|amend|supplement/iu.test(edit) ? 'amend' : 'replace'
    if (!/^(?:不|未|没有|并未|并非|而非|并不|not |no |without |rather than |instead of )/iu.test(edit))
      selected = relation
    else if (relation === selected) selected = undefined
  }
  return selected
}

export function versionComparison(turn: Turn) {
  if (
    /只(?:看|按|要)(?:当前|最新|现在)|(?:不要|无需|不用)(?:再)?(?:对比|比较|列出变化)|current only|do not compare/iu.test(
      turn.correction?.text ?? turn.text,
    )
  )
    return false
  if (changeIntent(turn)) return true
  return /(?:相对|相较|比起|相比|对比|比较).{0,12}(?:上[一]?轮|刚才|上回|原先)|旧版|新版.{0,16}(?:差异|变化|变动)|前后(?:差异|变化|对比|比较|变更)|(?:上|前)一?版|上次.{0,18}(?:比较|相比|变动|变化)|(?:相比|对比|比较).{0,16}(?:原来|上次|之前|先前|以前|上轮)|两版|新旧|before and after|previous version|what changed|compared (?:with|to) (?:the )?(?:last|previous)/iu.test(
    [turn.text, ...correctionsOf(turn).map((c) => c.text)].join('\n'),
  )
}
export function associate(db: Store, turn: Turn) {
  if (turn.continueFrom || turn.attempt > 1) return
  const prior = preceding(db, turn.taskId)
  if (!prior || prior.legacy || (turn.goal && prior.goal?.id !== turn.goal.id)) return
  const awaitingInput =
    !prior.verified &&
    (prior.prerequisite || prior.expected?.some((f) => f.state === 'pending' && f.verbatimHash))
  // A follow-up often starts by describing the change, then asks to
  // continue in a separate clause. Only an open delivery broadens this
  // match. A request to wait is not consent to resume an earlier task.
  if (
    awaitingInput &&
    !turn.goal &&
    /(?:先|暂时)?(?:别|不用|不要|无需|不必|停止|暂停)(?:再)?(?:继续|接着|续办)|(?:换个?|改个)(?:话题|问题)|(?:另开|新开)(?:个|一个)?(?:任务|话题)|\b(?:do not|don't|never) (?:continue|resume)\b/iu.test(
      turn.text,
    )
  )
    return
  const suppliesEvidence =
    awaitingInput &&
    /(?:补(?:的|交|齐|发|全|了|件|单|上|充的)|(?:原件|凭据|材料|附件|单据).{0,12}(?:放|到|补|上传)|要求不变|接着办|接着做|请继续|added (?:the|a)|now available|please (?:resume|continue))/iu.test(
      turn.text,
    )
  const clauses = awaitingInput ? turn.text.split(/[，。！？；,!?;\n]/u) : [turn.text]
  const resume = clauses.some((part) =>
    /^(?:请|麻烦|帮我|那就|再|那|就|好[的，, ]*)*(?:继续|接[着续]|接上|续办|沿用|接下来|(?:照|按)(?:刚才|之前|上轮)(?:的)?(?:要求)?继续|补齐|补充上一|根据上|基于上|上次|上轮|上一轮|按原要求|continue\b|resume\b|carry on\b)/iu.test(
      part.trim(),
    ),
  )
  if (!turn.goal && !suppliesEvidence && !versionComparison(turn) && !resume) return
  turn.continueFrom = prior.id
}
export function predecessors(db: Store, turn: Turn) {
  const rows: Turn[] = []
  let id = turn.continueFrom
  const seen = new Set([turn.id])
  while (id && !seen.has(id) && rows.length < 16) {
    const prev = db.get('turns', id)
    if (!prev || prev.taskId !== turn.taskId || prev.legacy) break
    seen.add(id)
    rows.unshift(prev)
    id = prev.continueFrom
  }
  return { rows, limited: !!id }
}

export function resumeContext(db: Store, turn: Turn) {
  const { rows, limited } = predecessors(db, turn)
  if (!rows.length) return ''
  const recent = rows.at(-1)!
  const requirements = rows.map((t) => [t.text, correctionText(t)].filter(Boolean).join('\n'))
  const priorAnswers = rows.flatMap((row, index) => decisions(row, index + 1))
  const notes = {
    answers: priorAnswers.length
      ? priorAnswers.slice(-12).map((f) => [f.name, f.text.slice(0, 450)])
      : undefined,
    original: requirements[0]?.slice(0, 3000),
    changes: requirements
      .slice(1)
      .slice(-4)
      .map((text) => text.slice(0, 800)),
    last: recent.steps.findLast((s) => s.status === 'done' && s.reading)?.reading?.resource.path,
    remaining: recent.outcome?.remaining.slice(0, 12),
    delivered:
      recent.prerequisite && recent.verified
        ? { name: recent.verified.name, version: recent.verified.version }
        : undefined,
    nextSearch: unfinishedLookup(rows)?.page,
    cancelled: rows
      .flatMap((t) => t.blocked?.filter((b) => b.dismissed).map((b) => b.detail) ?? [])
      .slice(-12),
    actions: recent.actions?.slice(-12),
    limited:
      limited ||
      requirements.length > 5 ||
      priorAnswers.length > 12 ||
      priorAnswers.some((f) => f.text.length > 450) ||
      undefined,
  }
  return (
    '续办记录（仅供核对，以最新要求为准）。保留尚未变更的交付要求，不要重复执行已提交的操作。cancelled 中的未发项已被用户取消。\n' +
    (turn.prerequisite && priorAnswers.length
      ? 'answers 是用户已经给出的答复，直接沿用。单项条件用 check_delivery 传 source（凭据路径）、keys（全部对象标识）、value（条件值）。表格加 field。主机会从已读原单核对标识。只有第二项交付条件才需要 additional，原单和答复都不填入。\n'
      : '') +
    (turn.prerequisite &&
    recent.prerequisite &&
    !recent.verified &&
    db.require('tasks', turn.taskId).roots.length
      ? '材料 ID 只对应当时的版本。按用户指定范围查补件。未点名补件时可用 workspace_files 看当前目录，同名换版按路径重读。\n'
      : '') +
    JSON.stringify(notes) +
    '\n\n当前要求\n'
  )
}

// Only continue from a concrete file already named by the last read.
// Never synthesize a write or spend another attempt on a cyclic reference.
export function nextReading(db: Store, turn: Turn) {
  if (
    turn.synthesis?.reason !== 'rounds' ||
    turn.status !== 'done' ||
    turn.requests.length ||
    turn.correction?.state === 'missed'
  )
    return
  const steps = turn.steps.slice(turn.revisedAfterStep ?? 0)
  if (!steps.every((s) => ['read_material', 'workspace_files'].includes(s.name) && s.status === 'done'))
    return
  const ending = steps.at(-1)
  const source = ending?.reading?.resource
  if (!ending || !source?.rootId || !source.path) return
  const root = db.get('roots', source.rootId)
  if (!root || !db.require('tasks', turn.taskId).roots.includes(root.id)) return
  const seen = new Set(
    [...predecessors(db, turn).rows, turn].flatMap((t) =>
      t.steps.flatMap((s) => {
        const r = s.reading?.resource
        return r && r.rootId === root.id ? [r.path] : []
      }),
    ),
  )
  const leads = new Set<string>()
  for (const [path] of ending.summary.matchAll(
    /[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*\.[a-z][a-z0-9]{0,10}\b/giu,
  )) {
    if (seen.has(path)) continue
    try {
      if (statSync(scoped(root, path)).isFile()) leads.add(path)
    } catch {
      /* No speculative continuation from a missing or inaccessible file. */
    }
  }
  const [lead] = leads
  if (leads.size !== 1 || !lead) return
  return {
    result: 'more' as const,
    evidence: '已读取 ' + source.path + '（' + source.hash.slice(0, 12) + '）',
    next: '在原目标范围内核实未读的关联文件 ' + JSON.stringify(lead),
  }
}
