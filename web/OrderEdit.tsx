import { tr } from './i18n/editors.ts'
import { useEffect, useRef, useState } from 'react'
import type { Adjustment, Artifact } from '../src/protocol/views.ts'
import { envelope, type Command } from '../src/protocol/envelope.ts'
import { parseCents, amountLimit, yuan } from '../src/protocol/money.ts'
import { useDesk } from './context.ts'
import { Dialog, Spinner } from './ui.tsx'
import { client, message } from './state/session.ts'

export type OrderCell = { line: number; row: string[]; column: number }

export function RevisionNote({ adjustment: a }: { adjustment: Adjustment }) {
  const changes = (['gross', 'refund'] as const).filter((k) => a.previous[k] !== a.next[k])
  return (
    <div className="money-note">
      <b>{a.order}</b>
      {changes.map((k) => (
        <span key={k}>
          {k === 'gross' ? tr('原金额') : tr('退款')} {yuan(a.previous[k])} → {yuan(a.next[k])}
        </span>
      ))}
      <strong>{tr('总计 {0} 元', yuan(a.total))}</strong>
    </div>
  )
}

export function OrderEdit({
  cell,
  artifact,
  version,
  close,
}: {
  cell: OrderCell
  artifact: Artifact
  version: number
  close: () => void
}) {
  const { home, session, tool, toast } = useDesk()
  const [basis, setBasis] = useState({ version, gross: cell.row[3]!, refund: cell.row[4]! })
  const [gross, setGross] = useState(basis.gross)
  const [refund, setRefund] = useState(basis.refund)
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const pending = useRef<Command | undefined>(undefined)
  const focus = useRef<HTMLInputElement>(null)
  useEffect(() => {
    focus.current?.focus()
    focus.current?.select()
  }, [])
  const stale = basis.version !== artifact.version
  const order = cell.row[0]!
  const g = parseCents(gross),
    r = parseCents(refund)
  const valid =
    g !== undefined && r !== undefined && Math.abs(g) < amountLimit && Math.abs(r) < amountLimit
  const grossChanged = g !== parseCents(basis.gross),
    refundChanged = r !== parseCents(basis.refund)
  async function compare() {
    lock(true)
    warn('')
    try {
      const latest = artifact.editions.at(-1)!
      const data = await client.preview(latest.resource.id, cell.line - 1)
      const row = data.kind === 'table' ? data.rows[0] : undefined
      if (!row || row[0] !== order || row.length !== 6)
        throw Error(tr('这笔订单已变化，请查看最新版本。'))
      if (!grossChanged) setGross(row[3]!)
      if (!refundChanged) setRefund(row[4]!)
      setBasis({ version: latest.version, gross: row[3]!, refund: row[4]! })
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  async function save() {
    if (busy || stale || !valid || (!grossChanged && !refundChanged)) return
    lock(true)
    warn('')
    const action = {
      kind: 'workbook.adjust',
      taskId: artifact.taskId,
      artifactId: artifact.id,
      version: basis.version,
      row: cell.line,
      order,
      gross,
      refund,
    } as const
    if (!pending.current || JSON.stringify(action) !== JSON.stringify(pending.current.action))
      pending.current = envelope(home, action)
    try {
      const command = pending.current
      const saved = await client.dispatch(command).catch(async (error) => {
        const known = await client.reconcile(command).catch(() => undefined)
        if (known?.state === 'accepted') return known.receipt
        throw error
      })
      close()
      tool({ type: 'artifact', id: artifact.id, version: saved.revision })
      toast(tr('已复算并保存第 {0} 版', saved.revision))
    } catch (e) {
      warn(message(e))
    } finally {
      session.refresh()
      lock(false)
    }
  }
  return (
    <Dialog
      title={tr('修改订单 {0}', order)}
      close={() => {
        if (!busy) close()
      }}
    >
      <form
        className="dialog-body"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <p className="muted wrap">
          {[cell.row[1], cell.row[2], tr('第 {0} 版', basis.version)].filter(Boolean).join(' · ')}
        </p>
        <div className="fields order-fields">
          <label className="field">
            {tr('原金额 · D{0}', cell.line)}
            <input
              ref={cell.column === 3 ? focus : undefined}
              aria-label={tr('原金额')}
              required
              inputMode="decimal"
              maxLength={32}
              value={gross}
              onChange={(e) => setGross(e.target.value)}
              disabled={busy}
            />
            <small>{tr('原值 {0}', yuan(Number(basis.gross)))}</small>
          </label>
          <label className="field">
            {tr('退款 · E{0}', cell.line)}
            <input
              ref={cell.column === 4 ? focus : undefined}
              aria-label={tr('退款')}
              required
              inputMode="decimal"
              maxLength={32}
              value={refund}
              onChange={(e) => setRefund(e.target.value)}
              disabled={busy}
            />
            <small>{tr('原值 {0}', yuan(Number(basis.refund)))}</small>
          </label>
        </div>
        {valid ? (
          <div className="money-note" aria-live="polite">
            {tr('订单净额 · F{0}', cell.line)}
            <strong>{tr('{0} 元', yuan((g - r) / 100))}</strong>
          </div>
        ) : (
          <p className="error">{tr('请填写有效金额，最多保留两位小数。')}</p>
        )}
        {stale ? (
          <p className="error">
            {tr(
              '报表已有第 {0} 版。可保留你修改的金额，并从新版补全其他值。核对后再保存。',
              artifact.version,
            )}
          </p>
        ) : basis.version !== version ? (
          <p className="muted">{tr('已载入新版本，请对照原值确认修改。')}</p>
        ) : (
          <p className="muted">
            {tr('分类和总额会一起更新。第 {0} 版仍可查看和下载。', basis.version)}
          </p>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button className="quiet" type="button" disabled={busy} onClick={close}>
            {tr('取消')}
          </button>
          {stale ? (
            <button type="button" className="primary" disabled={busy} onClick={() => void compare()}>
              {busy && <Spinner />}
              {tr('核对最新版本')}
            </button>
          ) : (
            <button className="primary" disabled={busy || !valid || (!grossChanged && !refundChanged)}>
              {busy && <Spinner />}
              {tr('保存并复算')}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  )
}
