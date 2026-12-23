import { englishOriginalProblem } from './text-file.ts'
import type {
  ActionReceipt,
  Turn,
  Task,
  Outcome,
  Remaining,
  OriginalTarget,
  OriginalReceipt,
} from './views.ts'

// Keep private request parameters and full server payloads out of receipts.
export function actionReceipt({
  id,
  name,
  target,
  state,
  attempt,
  manual,
  received,
  reconnect,
  programSignature,
  readback,
}: ActionReceipt): ActionReceipt {
  return {
    id,
    name,
    target,
    state,
    attempt,
    manual,
    received,
    reconnect,
    readback,
    ...(programSignature ? { programSignature } : {}),
  }
}

// Once a draft reached the reader, resubmitting the author job could repeat a
// write. A follow-up keeps the original evidence and the review in the thread.
export function needsFollowUp(turn: Turn) {
  return turn.review?.status === 'contradiction' || turn.review?.status === 'inconclusive'
}

export const actionLabels: Record<ActionReceipt['state'], string> = {
  issued: '已发出，等待回执',
  queued: '服务已收件排队，尚未完成',
  unknown: '没有确定回执，请核对后再操作',
  rejected: '服务明确拒绝，未执行',
  denied: '已核对，未执行',
  confirmed: '已收到服务回执',
}

export function receiptLabel(action: ActionReceipt) {
  if (action.programSignature && !action.manual) {
    if (action.state === 'confirmed') return '技能程序运行完成'
    if (action.state === 'rejected') return '技能程序未成功交付，请核对输入与运行环境'
    return '程序执行情况待核对，请勿重复运行'
  }
  if (action.reconnect && !action.manual && action.state === 'unknown')
    return '请重新连接后查原操作，勿重复提交'
  if (action.name === 'window/action' && action.state === 'confirmed' && !action.manual)
    return action.readback?.status === 'matched'
      ? '窗口回读与填写值一致'
      : '已触发操作并读回窗口，结果以页面回执为准'
  if (action.replacedBy) return '先前请求被拒，后续提交已确认'
  return action.manual && action.state === 'confirmed'
    ? '人工已核对，确认执行'
    : action.received && action.state === 'unknown'
      ? '已收到回执，仍需核对'
      : actionLabels[action.state]
}
export function readbackLabel(check: NonNullable<ActionReceipt['readback']>) {
  const finding = {
    pending: '尚未取得后续查询结果',
    matched: '查询结果与预期相符',
    different: '查询结果与预期不符',
  }[check.status]
  return check.labels.join('、') + ' · ' + finding
}

function notApplied(action: ActionReceipt) {
  return !action.replacedBy && (action.state === 'denied' || action.state === 'rejected')
}

// A finished reply and a successful external operation have different lifecycles.
export function actionStatus(turn: Turn) {
  const actions = turn.actions ?? []
  if (actions.some((a) => a.state === 'unknown' || a.state === 'issued')) return 'unconfirmed'
  if (actions.some((a) => a.state === 'queued')) return 'pending'
  return actions.some(notApplied) ? 'not_applied' : 'done'
}

export function actionNotice(turn: Pick<Turn, 'actions'>) {
  const actions = turn.actions ?? []
  const unresolved = actions.filter((a) => a.state !== 'confirmed' && !a.replacedBy)
  if (!unresolved.length) return
  const notice = unresolved.map((a) =>
    [
      a.name === 'window/action' ? '窗口操作' : a.name,
      a.target,
      receiptLabel(a),
      a.readback && readbackLabel(a.readback),
    ]
      .filter(Boolean)
      .join(' · '),
  )
  const count = actions.filter(notApplied).length
  if (count) notice.push('有 ' + count + ' 次操作未执行，请核对结果。')
  if (actions.some((a) => a.state === 'unknown' || a.state === 'issued'))
    notice.push('有外部操作尚未核实。请在工作台核对，避免重复提交。')
  return notice.join('\n')
}

// Transport success means a reply was produced. Only verified effects,
// output versions or a user's acceptance can attest to the work itself.
export function originalRemaining(target: OriginalTarget): Remaining | undefined {
  if (
    target.stage === 'applied' ||
    target.stage === 'accepted' ||
    target.stage === 'cancelled' ||
    (target.stage === 'undone' && target.withdrawnBy) ||
    target.stage === 'matched' ||
    (target.stage === 'draft' && target.allowCopy)
  )
    return
  const filename = target.source?.path ?? target.path ?? target.source?.name
  const name = filename ?? '指定原件'
  const original = filename ?? 'Original file'
  if (target.unavailable)
    return {
      kind: 'edit',
      reference: target.source?.id ?? target.pendingId,
      detail:
        name +
        ' · ' +
        target.unavailable +
        (target.artifactId ? '原件未动，请决定是否只收这份副本。' : '原件未动。可先确认是否接受副本。'),
      translations: {
        en: {
          detail:
            original +
            ' · ' +
            englishOriginalProblem(target.unavailable) +
            (target.artifactId
              ? ' Original unchanged. Decide whether to accept just this copy.'
              : ' Original unchanged. You can accept a copy instead.'),
        },
      },
    }
  if (target.stage === 'missing' && target.unread)
    return {
      kind: 'edit',
      reference: target.source?.id ?? target.pendingId,
      detail: name + ' · 尚未读取原件，请核对路径后续办。',
      translations: {
        en: { detail: original + ' · Original not read yet. Check the path before resuming.' },
      },
    }
  if (target.stage === 'missing' && !target.source?.rootId)
    return {
      kind: 'edit',
      reference: target.source?.id ?? target.pendingId,
      detail: name + ' · 尚未连接原件。请添加工作目录并选择要修改的原文件。',
      translations: {
        en: {
          detail:
            original + ' · Original not connected. Add its working folder and select the file to edit.',
        },
      },
    }
  return {
    kind: 'edit',
    reference: target.source?.id,
    translations: {
      en: {
        detail:
          original +
          (target.stage === 'missing'
            ? ' · No draft yet. Confirm and reread the original.'
            : target.stage === 'undone'
              ? ' · Update undone. Original restored.'
              : ' · Draft ready to apply to the original.'),
      },
    },
    detail:
      name +
      (target.stage === 'missing'
        ? ' · 还没有基于原件的改稿，请确认文件并重新读取。'
        : target.stage === 'undone'
          ? ' · 已撤销，原件恢复。'
          : ' · 改稿已备好，原件待应用。'),
  }
}
export function originalReceipt(turnId: string, target: OriginalTarget): OriginalReceipt {
  return {
    turnId,
    name: target.source?.path ?? target.path ?? target.source?.name ?? '指定原件',
    stage: target.stage === 'draft' && (target.allowCopy || target.unavailable) ? 'copy' : target.stage,
    sourceId: target.source?.id ?? target.pendingId,
    artifactId: target.artifactId,
  }
}

const originalLabels: Record<OriginalReceipt['stage'], string> = {
  applied: '原件已应用并读回',
  matched: '原件内容已一致',
  accepted: '已接受副本，原件未修改',
  cancelled: '已取消此项',
  copy: '副本已备好，原件未修改',
  undone: '已撤销写回',
  missing: '原件待核对',
  draft: '改稿已备好，原件待应用',
}

export function deliveryLabel(
  task: Pick<Task, 'status' | 'outcome'>,
  counts = {
    open: (n: number) => n + ' 份原件待核对',
    processed: (n: number) => n + ' 份文件已处理',
  },
) {
  const { status, outcome } = task
  if (status === 'pending') return '外部服务排队中'
  if (status === 'unconfirmed') return '外部操作待核对'
  if (status === 'not_applied')
    return outcome?.remaining.some((r) => r.kind === 'program' && r.reference)
      ? '技能程序未成功交付'
      : '有外部操作未执行'
  if (status === 'review') return '目标待你确认'
  if (status !== 'done' && status !== 'partial') return
  const files = outcome?.originals ?? []
  if (status === 'partial') {
    if (outcome?.remaining.some((r) => r.kind === 'followup')) return '等待继续查验'
    if (!files.length || outcome?.remaining.some((r) => r.kind !== 'edit')) return '工作部分完成'
    const open = files.filter((f) => ['missing', 'undone', 'draft'].includes(f.stage))
    if (!open.length) return '工作部分完成'
    return open.length > 1 ? counts.open(open.length) : originalLabels[open[0]!.stage]
  }
  if (!files.length) return
  return files.every((f) => f.stage === files[0]!.stage)
    ? originalLabels[files[0]!.stage]
    : counts.processed(files.length)
}

export function outputDetail(f: import('./views.ts').ExpectedFile, language: 'zh-CN' | 'en' = 'zh-CN') {
  if (language === 'en') {
    if (f.awaitingEvidence) return f.name + ' · Waiting for evidence. No file created yet.'
    if (f.stale?.length && f.state === 'pending')
      return (
        f.name + ' · ' + f.stale.slice(0, 2).join(', ') + '. Kept v' + f.after + '. Update separately.'
      )
    return (
      f.name +
      (f.program
        ? ' · Still waiting for the program output and receipt.'
        : f.after
          ? ' · The requested update to v' + f.after + ' is pending.'
          : ' · Requested file not yet delivered.')
    )
  }
  if (f.awaitingEvidence) return f.name + ' · 等待补齐交付依据，尚未出件。'
  if (f.stale?.length && f.state === 'pending')
    return f.name + ' · ' + f.stale.slice(0, 2).join('、') + '。第 ' + f.after + ' 版保留，需单独更新。'
  return (
    f.name +
    (f.program
      ? ' · 尚未取得指定程序的成果和回执。'
      : f.after
        ? ' · 尚未按新要求更新第 ' + f.after + ' 版。'
        : ' · 尚未交付指定文件。')
  )
}

export function classify(turn: Turn, task: Task, hasOutput = false): Outcome {
  const remaining: Remaining[] = []
  if (turn.prerequisite && !turn.prerequisite.proof && !turn.expected?.length)
    remaining.push({ kind: 'check', detail: '等待补齐交付依据，尚未出件。' })
  if (turn.prerequisite?.proof && !turn.verified && !turn.expected?.length && !turn.originals?.length)
    remaining.push({ kind: 'check', detail: '已核对依据，尚未生成交付文件。' })
  if (turn.proposalGap) remaining.push({ kind: 'check', detail: turn.proposalGap })
  for (const result of turn.example?.results ?? [])
    if (!result.passed)
      remaining.push({
        kind: 'check',
        detail: '样例未通过 · ' + result.text,
        translations: { en: { detail: 'Example failed · ' + result.text } },
      })
  if (turn.methodGap) remaining.push({ kind: 'check', detail: turn.methodGap })
  if (turn.preferenceGap) remaining.push({ kind: 'check', detail: turn.preferenceGap })
  for (const page of turn.pageFailures ?? []) remaining.push({ kind: 'check', detail: page.detail })
  for (const gap of turn.tableGaps ?? [])
    remaining.push({ kind: 'check', detail: gap.name + ' · ' + gap.detail })
  if (turn.changedSkill) remaining.push({ kind: 'check', detail: turn.changedSkill.detail })
  if (turn.answerGap) remaining.push({ kind: 'check', detail: turn.answerGap })
  if (turn.calculationGap) remaining.push({ kind: 'check', detail: turn.calculationGap })
  if (turn.decisionGap) remaining.push({ kind: 'search', detail: turn.decisionGap })
  const goal = turn.goal?.id === task.goal?.id ? task.goal : undefined
  if (goal?.state === 'review') remaining.push({ kind: 'goal', detail: goal.reason || '目标待你确认' })
  if (turn.trailGap && goal?.state !== 'met') remaining.push({ kind: 'search', ...turn.trailGap })
  if (turn.synthesis?.reason === 'rounds' && !turn.verified && goal?.state !== 'met') {
    const source = turn.steps.findLast((s) => s.reading && s.status === 'done')?.reading?.resource
    remaining.push({
      kind: 'search',
      detail:
        '本轮已到执行上限。' +
        (source ? '最后查阅了「' + (source.path ?? source.name) + '」。' : '') +
        '请核对尚缺的部分。',
      translations: {
        en: {
          detail:
            'Run limit reached. ' +
            (source ? 'Last file read: “' + (source.path ?? source.name) + '”. ' : '') +
            'Review what’s missing.',
        },
      },
      reference: source?.id,
    })
  }
  for (const f of turn.reversal?.members ?? []) {
    if (f.verified && f.issue) remaining.push({ kind: 'check', detail: f.path + ' · ' + f.issue })
    else if (!f.verified)
      remaining.push({
        kind: 'edit',
        turnId: turn.reversal!.turnId,
        reference: f.sourceId,
        detail: f.path + ' · ' + (f.issue ?? '撤销差异待确认，尚未恢复。'),
      })
  }
  for (const target of turn.originals ?? []) {
    const issue = originalRemaining(target)
    if (issue) remaining.push(issue)
  }
  for (const target of turn.expected ?? []) {
    if (target.state === 'pending')
      remaining.push({
        kind: 'output',
        detail: outputDetail(target),
        translations: { en: { detail: outputDetail(target, 'en') } },
        reference: target.id,
      })
  }
  const programs = turn.requests?.filter((q) => q.program && q.revision === turn.revision) ?? []
  for (const request of programs) {
    if (!turn.actions?.some((a) => a.programSignature === request.program!.signature)) {
      remaining.push({
        kind: 'program',
        translations: {
          en: {
            detail:
              request.program!.path +
              (request.answer === '拒绝'
                ? ' · Run declined. No result.'
                : ' · Not run. Check the program version and inputs.'),
          },
        },
        detail:
          request.program!.path +
          (request.answer === '拒绝'
            ? ' · 已拒绝运行，未取得程序结果。'
            : ' · 未执行，请核对程序版本和输入。'),
      })
    }
  }
  const last = turn.steps.at(-1)
  const stalled = turn.stalled ?? (last?.failure && last.failure.count >= 2 ? last.summary : undefined)
  if (stalled && !remaining.some((r) => r.kind === 'program' || r.kind === 'output'))
    remaining.push({ kind: 'search', detail: stalled })
  const lastEdit = turn.steps
    .slice(turn.revisedAfterStep ?? 0)
    .findLast((s) => s.name === 'write_document' || s.name === 'edit_document')
  if (
    lastEdit?.status === 'error' &&
    !turn.verified &&
    !turn.originals?.some((o) => o.stage === 'missing') &&
    !turn.expected?.some((f) => f.state === 'pending')
  )
    remaining.push({ kind: 'edit', detail: '最后一次文档修改未保存，请核对最新版本后继续。' })
  for (const d of turn.delegations ?? []) {
    if (d.revision === turn.revision && d.attempt === turn.attempt && d.state !== 'done')
      remaining.push({
        kind: 'delegation',
        reference: d.taskId,
        detail: d.assistant + ' 未能完成查证 · ' + d.question.slice(0, 120),
        translations: {
          en: { detail: d.assistant + ' couldn’t finish checking · ' + d.question.slice(0, 120) },
        },
      })
  }
  for (const b of turn.blocked ?? []) {
    if (!b.dismissed && b.revision === turn.revision)
      remaining.push({ kind: 'check', detail: b.detail, reference: b.fingerprint })
  }
  for (const a of turn.actions ?? []) {
    if (a.state !== 'confirmed' && !a.replacedBy)
      remaining.push({
        kind: a.programSignature ? 'program' : 'action',
        reference: a.id,
        detail: [a.name, a.target, receiptLabel(a)].filter(Boolean).join(' · '),
      })
  }
  const external = actionStatus(turn)
  const state =
    external !== 'done'
      ? external
      : goal?.state === 'review'
        ? 'review'
        : remaining.length
          ? 'partial'
          : goal?.state === 'met' ||
              turn.verified ||
              turn.reversal?.members.every((f) => f.verified) ||
              turn.requests.some((q) => q.revision === turn.revision && q.methodChange?.saved) ||
              hasOutput ||
              turn.actions?.some((a) => a.state === 'confirmed')
            ? 'delivered'
            : 'replied'
  const originals: OriginalReceipt[] = [
    ...(turn.reversal?.members ?? [])
      .filter((m) => m.verified)
      .map((m) => ({
        turnId: turn.reversal!.turnId,
        sourceId: m.sourceId,
        artifactId: m.artifactId,
        name: m.path,
        stage: 'undone' as const,
      })),
    ...(turn.originals ?? []).map((f) => originalReceipt(turn.id, f)),
    ...(turn.copies ?? []).map((f) => ({ ...f, turnId: turn.id, stage: 'copy' as const })),
  ]
  return { state, remaining, ...(originals.length ? { originals } : {}) }
}

export function outcomeStatus(outcome: Outcome) {
  return outcome.state === 'replied' || outcome.state === 'delivered' ? 'done' : outcome.state
}

export function outcomeNotice(turn: Pick<Turn, 'actions' | 'outcome'>) {
  const missing =
    turn.outcome?.remaining.filter(
      (r) =>
        (r.kind !== 'action' && r.kind !== 'program') ||
        !turn.actions?.some((a) => a.id === r.reference),
    ) ?? []
  const files =
    turn.outcome?.originals
      ?.filter((f) => !['missing', 'undone', 'draft'].includes(f.stage))
      .map((f) => f.name + ' · ' + originalLabels[f.stage]) ?? []
  return [actionNotice(turn), ...files, ...missing.map((r) => r.detail)].filter(Boolean).join('\n')
}
