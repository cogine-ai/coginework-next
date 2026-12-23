import { decisionTitle } from './i18n/decisions.ts'
import { remainingDetail, requestLabel } from './i18n/receipts.ts'
import { tr } from './i18n/conversation.ts'
import { ArrowUpRight } from 'lucide-react'
import { mayAnswer, openQuestion } from '../src/protocol/decisions.ts'
import { useDesk } from './context.ts'
import type { Turn, Remaining } from '../src/protocol/views.ts'

function focus(id: string) {
  const target = document.getElementById(id)
  if (!target) return
  target.focus({ preventScroll: true })
  target.scrollIntoView({ block: 'center' })
}

// Put the next decision at the reading edge. This is a projection of the
// current turn and host receipts, never another queue with its own status.
export function NextAction({ turn }: { turn?: Turn }) {
  const { item, home, owner, canEdit } = useDesk()
  if (!turn || !item || item.task.archived || item.task.legacy) return null
  const { task } = item
  const q = turn.requests.find((r) => openQuestion(r, turn.revision, turn.status))
  const targets = [
    ...new Set(
      [
        ...(turn.originals ?? []).map((o) => o.path ?? o.source?.path),
        ...(turn.expected ?? []).map((f) => f.name),
        ...(q?.program?.outputs ?? []),
      ].filter((s): s is string => !!s),
    ),
  ]
  const reversals = turn.reversal?.members.filter((m) => !m.verified) ?? []
  const pending =
    task.outcome?.remaining.filter(
      (r) =>
        (r.kind === 'output' || r.kind === 'edit') &&
        !reversals.some((m) => m.sourceId === r.reference),
    ) ?? []
  const carry =
    item.carry?.filter((r) => !targets.some((name) => r.detail.startsWith(name + ' · '))) ?? []
  const jump = (r: Remaining) => {
    const receipt = task.outcome?.originals?.find((p) => p.sourceId === r.reference && p.artifactId)
    const id =
      receipt && !r.turnId
        ? 'original-' + turn.id + '-' + r.reference
        : 'remaining-' + turn.id + '-' + r.reference
    const action = receipt
      ? owner
        ? tr('核对改稿')
        : tr('查看改稿 · 写回需主机确认')
      : canEdit
        ? task.paused
          ? tr('处理待办后恢复队列')
          : tr('查看未完成项')
        : tr('请在控制端或主机继续')
    return (
      <button key={id} onClick={() => focus(id)}>
        <span>
          {remainingDetail(r)}
          <small>{action}</small>
        </span>
        <ArrowUpRight />
      </button>
    )
  }
  if (!q && !reversals.length && !carry.length && !pending.some((r) => r.reference)) return null
  return (
    <nav className="next-action" aria-label={tr('当前可办事项')}>
      {q && (
        <button onClick={() => focus('decision-' + q.id)}>
          <span>
            <strong>
              {mayAnswer(home, q)
                ? q.kind === 'question'
                  ? tr('在此回复')
                  : owner
                    ? tr('在主机确认')
                    : tr('本机可确认')
                : requestLabel(home, q)}
            </strong>{' '}
            · {decisionTitle(q)}
            {!!targets.length && <small>{targets.join(tr('、'))}</small>}
          </span>
          <ArrowUpRight />
        </button>
      )}
      {!!reversals.length && (
        <button onClick={() => focus('original-group-' + turn.id)}>
          <span>
            {tr('撤销 {0} 份原件的改动', reversals.length)}
            <small>{owner ? tr('核对撤销差异') : tr('需在主机核对撤销差异')}</small>
          </span>
          <ArrowUpRight />
        </button>
      )}
      {pending.filter((r) => r.reference).map(jump)}
      {!!carry.length && (
        <details>
          <summary>{tr('上次仍待处理 · {0} 项', carry.length)}</summary>
          {carry.map((r) => (
            <p key={r.reference}>{remainingDetail(r)}</p>
          ))}
        </details>
      )}
    </nav>
  )
}
