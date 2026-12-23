import { tr } from './i18n/extensions.ts'
import { useState, useEffect } from 'react'
import { ChevronRight, Send, RefreshCcw } from 'lucide-react'
import type { Action } from '../src/protocol/commands.ts'
import type { Delivery, DeliveryPage } from '../src/protocol/channels.ts'
import { useDesk } from './context.ts'
import { Dialog, shortTime, Spinner } from './ui.tsx'
import { client, message } from './state/session.ts'

const status = {
  webhook: '回调入口就绪',
  connecting: '正在连接',
  connected: '长连接已建立',
  reconnecting: '正在重连',
  failed: '连接失败，请检查应用凭据和事件订阅',
} as const
const label = {
  sent: '已送达',
  declined: '未送达',
  pending: '待发送',
  sending: '发送中',
  unknown: '回执不明',
  detached: '已停止投递',
} as const

export function Channels() {
  const { modal, home, send, nav, toast, session } = useDesk()
  const channels = home.channels
  const [problems, filter] = useState(!!channels?.attention)
  const [back, pages] = useState<number[]>([])
  const [confirm, set] = useState('')
  const [problem, warn] = useState('')
  const [refresh, reload] = useState(0)
  const [data, result] = useState<DeliveryPage>()
  const [busy, lock] = useState(false)
  const before = back.at(-1)
  useEffect(() => {
    const abort = new AbortController()
    client
      .deliveries(before, problems, abort.signal)
      .then((p) => {
        if (!abort.signal.aborted) result(p)
      })
      .catch((e) => {
        if (!abort.signal.aborted) warn(message(e))
      })
    return () => abort.abort()
  }, [home.cursor, before, problems, refresh])
  async function act(a: Action, note: string) {
    if (busy) return
    lock(true)
    warn('')
    try {
      await send(a)
      set('')
      toast(note)
      reload((n) => n + 1)
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  function review(row: Delivery, confirmed = false) {
    void act(
      {
        kind: 'delivery.review',
        deliveryId: row.id,
        revision: row.revision,
        outcome: confirmed ? 'confirmed' : 'not_received',
      },
      confirmed ? tr('已标记收到') : tr('已提交补发'),
    )
  }
  return (
    <Dialog title={tr('渠道投递')} close={() => modal()} wide>
      <div className="dialog-body">
        {channels?.connections?.map((c) => (
          <div className="line channel-status" key={c.channel}>
            <strong>{c.channel === 'feishu' ? tr('飞书') : 'Telegram'}</strong>
            <span role="status" className={c.state === 'failed' ? 'danger' : 'muted'}>
              {tr(status[c.state])}
            </span>
            <span className="push" />
            <small className="muted">
              {c.files ? tr('文字和成果文件') : tr('仅回复文字')}
              {c.inputs ? tr(' · 可引用私聊资料') : ''}
            </small>
          </div>
        ))}
        {!channels?.routes.length && (
          <p>{tr('还没有关联的会话。通过已配置的机器人发来第一条消息后，会话会显示在这里。')}</p>
        )}
        {channels?.routes.map((r) => (
          <div key={r.id} className="channel-record">
            <div className="line">
              <Send />
              <strong>{r.label}</strong>
              <span className="push" />
              <button
                className="secondary"
                disabled={busy || (!r.available && !r.enabled)}
                onClick={() => set(confirm === r.id ? '' : r.id)}
              >
                {confirm === r.id ? tr('取消') : r.enabled ? tr('解除关联') : tr('重新关联')}
              </button>
            </div>
            <small className="muted">
              {!r.available
                ? tr('当前主机未连接')
                : r.enabled
                  ? r.files
                    ? tr('发送文字和本轮交付的成果文件')
                    : tr('仅发送文字')
                  : tr('已解除')}
            </small>
            {confirm === r.id && (
              <>
                <p>
                  {r.enabled
                    ? tr('相关计划会暂停，未发送的消息会停止投递。已发出的消息无法收回。')
                    : tr('将从下一条新消息开始建立任务。旧的投递和计划不会自动恢复。')}
                </p>
                <div className="actions">
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      void act(
                        {
                          kind: 'channel.set',
                          routeId: r.id,
                          enabled: !r.enabled,
                          revision: r.revision,
                        },
                        r.enabled ? tr('已解除关联') : tr('已重新关联'),
                      )
                    }
                  >
                    {r.enabled ? tr('确认解除') : tr('确认重新关联')}
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
        <div className="line">
          {[tr('全部'), tr('待核对')].map((name, i) => (
            <button
              className={'pill ' + (problems === !!i ? 'selected' : '')}
              key={i}
              onClick={() => {
                filter(!!i)
                pages([])
                set('')
                result(undefined)
                reload((n) => n + 1)
              }}
            >
              {name}
            </button>
          ))}
          <span className="push" />
          <button
            className="quiet"
            onClick={() => {
              warn('')
              session.refresh()
              reload((n) => n + 1)
            }}
          >
            <RefreshCcw />
            {tr('刷新')}
          </button>
        </div>
        {problem && (
          <p role="alert" className="error">
            {problem}
          </p>
        )}
        {!data && !problem && <Spinner />}
        {data?.deliveries.length === 0 && (
          <p className="muted">{problems ? tr('没有需要核对的投递。') : tr('还没有投递记录。')}</p>
        )}
        {data?.deliveries.map((row) => {
          const route = channels?.routes.find((r) => r.id === row.routeId)
          const issue = row.state === 'unknown' || row.state === 'declined'
          const open = confirm === row.id
          return (
            <div className="channel-record" key={row.id}>
              <div className="line">
                <strong>
                  {{ question: tr('追问'), answer: tr('答复'), file: tr('成果') }[row.kind]}
                </strong>
                <span className={issue ? 'danger' : 'muted'}>
                  {tr(label[row.state])}
                  {row.confirmedByOwner && tr(' · 手动核对')}
                </span>
                <span className="push" />
                <small>{shortTime(row.updated)}</small>
              </div>
              <p>{row.summary}</p>
              <small className="muted">
                {tr(
                  '{0}{1}{2} · 尝试 {3} 次',
                  route?.label ?? tr('已断开'),
                  row.message ? tr(' · 原消息 {0}', row.message) : '',
                  row.remoteId ? tr(' · 回执 {0}', row.remoteId) : '',
                  row.attempts,
                )}
              </small>
              <div className="actions">
                {issue && (
                  <button className="secondary" onClick={() => set(open ? '' : row.id)}>
                    {open ? tr('取消') : tr('核对结果')}
                  </button>
                )}
                <button className="quiet" onClick={() => nav(row.taskId)}>
                  {tr('查看任务')}
                  <ChevronRight />
                </button>
              </div>
              {issue && open && (
                <>
                  <p>
                    {tr(
                      '{0} 补发只发送原内容，不会重新执行任务。',
                      row.state === 'unknown'
                        ? tr('未收到可靠回执，请先在原会话核对。重复发送可能产生两份消息。')
                        : tr('渠道明确拒收了这次投递。'),
                    )}
                  </p>
                  <div className="actions">
                    {row.state === 'unknown' && (
                      <button className="secondary" disabled={busy} onClick={() => review(row, true)}>
                        {tr('已收到')}
                      </button>
                    )}
                    <button
                      className="primary"
                      disabled={busy || !route?.enabled || !route.available}
                      onClick={() => review(row)}
                    >
                      {tr('确认未收到，补发')}
                    </button>
                  </div>
                </>
              )}
            </div>
          )
        })}
        {(!!data?.before || back.length > 0) && (
          <div className="actions">
            <button
              className="secondary"
              disabled={!back.length}
              onClick={() => pages(back.slice(0, -1))}
            >
              {tr('上一页')}
            </button>
            <button
              className="secondary"
              disabled={!data?.before}
              onClick={() => pages([...back, data!.before!])}
            >
              {tr('下一页')}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
