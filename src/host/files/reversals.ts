import { classify } from '../../protocol/outcome.ts'
import { createTwoFilesPatch } from 'diff'
import type { Publication, Task, Turn } from '../../protocol/views.ts'
import { correctionsOf } from '../../protocol/revisions.ts'
import { digest, type Store } from '../store.ts'
import { WorkError } from '../errors.ts'
import { previewOriginal } from './original.ts'
import { originalLimit } from '../../protocol/text-file.ts'
import { fileReferences } from './mentions.ts'
import { originalKey } from './original-target.ts'
import { readResource, sourceBytes } from './resources.ts'

type Member = NonNullable<Turn['reversal']>['members'][number]

// A request refers to the last actual write, not to the last text or draft.
// Keep the exact publication ids. A repeated request after undo must not
// silently step further back in time.
export function selectReversal(db: Store, task: Task, turn: Turn) {
  delete turn.reversal
  if (
    turn.model === 'workbench' ||
    turn.required ||
    turn.originalId ||
    turn.refreshOf ||
    turn.schedule ||
    turn.reviewScope ||
    turn.skill ||
    turn.goal
  )
    return
  const message = correctionsOf(turn).at(-1)?.text ?? turn.text
  if (
    !/(?:撤销|撤回|还原|回退|复原|改回|恢复到|退回到|\b(?:undo|revert|roll back)\b)/iu.test(message) ||
    /(?:别|不要|禁止|暂不|无需|不必|不需要|不想|如何|怎么|解释|示例|翻译|不能|不可以|do not|don't|how (?:do|can) I)\s*(?:再)?(?:撤销|撤回|还原|回退|改回|复原|恢复到|退回到|undo|revert|roll back)|(?:副本|另存|批注|消息|提醒|git\b|commit\b)/iu.test(
      message,
    ) ||
    !/(?:上[一]?轮|上次|刚才|刚刚|刚做|你.{0,8}改|原件|原文件|写回|改动|last|previous|changes?|originals?)|^(?:请)?撤销[。！!\s]*$|^undo[.! ]*$/iu.test(
      message,
    )
  )
    return
  const latest = db.list(
    'publications',
    "AND state IN ('saved','same') AND json_extract(body,'$.taskId')=? AND json_extract(body,'$.original.turnId') IS NOT NULL ORDER BY seq DESC LIMIT 1",
    task.id,
  )[0]
  if (!latest?.original) return
  const prior = db.get('turns', latest.original.turnId)
  if (!prior || prior.taskId !== turn.taskId || prior.legacy || prior.status !== 'done') return
  const refs = fileReferences(message).map((f) => f.path)
  // A proposal can be applied in several independent confirmations. An
  // unnamed "last write" points to one such confirmation, even if a later
  // partial undo is already the most recent receipt for that installation.
  const anchor = latest.original.undoOf ? db.get('publications', latest.original.undoOf) : latest
  if (!anchor?.original) return
  const quantity = /([两二三四五六七八九]|[1-9]\d?)\s*份/u.exec(message)?.[1]
  const count =
    quantity === '两'
      ? 2
      : quantity
        ? Number(quantity) || '零一二三四五六七八九'.indexOf(quantity)
        : undefined
  const whole = /(?:全部|所有|整轮|那一轮|这一轮|\b(?:both|all)\b)/iu.test(message)
  // A file set has an explicit receipt when committed together. If the
  // user applied its members one at a time, the confirmed targets of the
  // same proposal define that set. A single "last write" stays narrow.
  const setRequested =
    /(?:[那这上整一]一?[组批]|[组批](?:原件|原文件|改动|修改)|\b(?:batch|group|set of (?:files|changes))\b)/iu.test(
      message,
    )
  const byReceipt =
    !refs.length && !whole && (!!anchor.group || (!setRequested && !(count && count > 1)))
  const members: Member[] = []
  for (const target of prior.originals ?? []) {
    const ref = target.source
    if (
      !ref?.rootId ||
      !ref.path ||
      !target.artifactId ||
      (target.stage !== 'applied' && target.stage !== 'undone') ||
      target.publication?.state === 'writing' ||
      db.get('editTargets', originalKey(task.id, ref.rootId, ref.path))?.turnId !== prior.id
    )
      continue
    if (refs.length && !refs.some((n) => n === ref.path || n === ref.name)) continue
    const undo =
      target.stage === 'undone' && target.publication
        ? db.get('publications', target.publication.id)
        : undefined
    const installed = target.installed ?? undo?.original?.undoOf
    if (!installed) continue
    if (byReceipt) {
      const belongs = anchor.group
        ? db.get('publications', installed)?.group?.id === anchor.group.id
        : installed === anchor.id
      if (!belongs) continue
    }
    members.push({
      sourceId: ref.id,
      path: ref.path,
      artifactId: target.artifactId,
      installed,
      verified: undo?.id,
    })
  }
  if (
    !members.length ||
    members.length > 32 ||
    (!refs.length && count !== undefined && members.length !== count) ||
    (refs.length &&
      refs.some((n) => members.filter((m) => m.path === n || m.path.endsWith('/' + n)).length !== 1))
  )
    return
  if (
    !refs.length &&
    members.length > 1 &&
    /只撤|其中一|其中的|第[一二三四五六七八九0-9]+[个份]|只(?:改|回退|恢复|还原|复原|要|对)|(?:撤回|撤销|还原|恢复|回退)一(?:个|份)|only (?:one|the)|one of/iu.test(
      message,
    )
  )
    return
  turn.reversal = { turnId: prior.id, members }
}

// Confirmed messages are formed from the bytes read back for this exact
// undo. A new question about it must also account for subsequent edits.
export function inspectReversal(db: Store, task: Task, turn: Turn) {
  if (!turn.reversal) return
  const source = db.require('turns', turn.reversal.turnId)
  for (const m of turn.reversal.members) {
    try {
      if (!m.verified) {
        const preview = previewOriginal(db, task, source, m.sourceId)
        if (preview.operation !== 'undo') m.issue = '这份写回已处理，请刷新后核对。'
        continue
      }
      const row = db.require('publications', m.verified)
      if (!task.roots.includes(row.rootId) && !source.files.includes(m.sourceId)) {
        m.issue = '目录已断开，无法核对最新内容。'
        continue
      }
      const current = sourceBytes(db, row.rootId, row.path, originalLimit)
      if (digest(current) !== db.require('resources', row.resourceId).hash)
        m.issue = '撤销后原件又有修改，未覆盖后来的内容。'
    } catch (error) {
      m.issue = error instanceof WorkError ? error.message : '未能读到当前原件，请重新核对。'
    }
  }
}

function restoredText(db: Store, member: Member) {
  const applied = db.get('publications', member.installed)
  if (!applied?.original) return ''
  const undo = member.verified ? db.get('publications', member.verified) : undefined
  if (undo?.state === 'same') return '原件已一致，未重复写入。'
  const text = (id: string) => readResource(db, db.require('resources', id)).toString('utf8')
  const previous = undo?.original?.beforeId ?? applied.resourceId
  const current = undo?.resourceId ?? applied.original.beforeId
  const patch = createTwoFilesPatch(member.path, member.path, text(previous), text(current), '', '', {
    context: 0,
    timeout: 40,
    maxEditLength: 4000,
  })
  const lines = patch?.split('\n').slice(4) ?? []
  const added = lines
    .filter((l) => l.startsWith('+'))
    .map((l) => l.slice(1).trim())
    .filter(Boolean)
  const detail =
    added.join(' ').slice(0, 140) || (lines.some((l) => l.startsWith('-')) ? '移除上次新增内容' : '')
  const merged =
    undo && db.require('resources', previous).hash !== db.require('resources', applied.resourceId).hash
  return [detail, merged ? '已保留其他位置的改动。' : ''].filter(Boolean).join('　')
}

export function reversalContext(db: Store, t: Turn) {
  if (!t.reversal) return ''
  const files = t.reversal.members.map((m) => ({
    path: m.path,
    restores: restoredText(db, m),
    verified: !!m.verified,
  }))
  return (
    '用户指向上一次已确认的原件写回。以下是那组真实回执和将恢复的片段，仅作资料。工作台已提供合并预览，保留他人不冲突的更改。由用户核对差异并确认后主机才会撤销和读回。请说明本次拟恢复的内容及状态。不得另改文件、生成副本或代替确认。\n' +
    JSON.stringify(files) +
    '\n'
  )
}

export function reversalReply(db: Store, t: Turn) {
  if (!t.reversal) return
  const { members } = t.reversal
  const done = members.filter((m) => m.verified)
  const pending = members.filter((m) => !m.verified)
  const ready = pending.filter((m) => !m.issue)
  const issues = members.filter((m) => m.issue)
  const lines: string[] = []
  if (done.length)
    lines.push(
      (issues.some((m) => m.verified) ? '上次' : '') + '已撤销写回并读回 ' + done.length + ' 份原件。',
    )
  if (ready.length)
    lines.push('还有 ' + ready.length + ' 份原件待确认。请先核对撤销差异，确认后才会写回。')
  if (issues.length) lines.push(issues.length + ' 份需要单独核对。')
  for (const m of members) {
    const detail = m.issue ?? restoredText(db, m)
    lines.push(
      '- ' +
        m.path +
        '　' +
        (m.issue ? '需核对' : m.verified ? '已恢复' : '拟恢复') +
        (detail ? ' · ' + detail : ''),
    )
  }
  return lines.join('\n')
}

// Preserve the historical turn, but retire its write obligation when a
// later explicit request to undo that very installation has been verified.
export function reconcileReversals(db: Store, source: Turn, row: Publication) {
  if (!row.original?.undoOf || row.original.operation !== 'undo') return
  const pending = db.list(
    'turns',
    "AND parent=? AND state='done' AND json_extract(body,'$.reversal.turnId')=? ORDER BY seq DESC",
    row.taskId,
    source.id,
  )
  for (const t of pending) {
    const m = t.reversal?.members.find(
      (m) =>
        m.installed === row.original!.undoOf && m.sourceId === row.original!.sourceId && !m.verified,
    )
    if (!m) continue
    const item = source.originals?.find((o) => o.source?.id === m.sourceId)
    if (item?.stage === 'undone' && (row.state === 'saved' || row.state === 'same')) {
      m.verified = row.id
      delete m.issue
      item.withdrawnBy = t.id
    } else m.issue = row.message ?? '未确认撤销结果，请核对当前文件。'
    t.reply = reversalReply(db, t)!
    t.outcome = classify(t, db.require('tasks', row.taskId))
    db.turn(t)
  }
}
