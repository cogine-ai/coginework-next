import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { tokens, type UsageReport } from '../src/protocol/usage.ts'
import type { Usage } from '../src/protocol/views.ts'
import { Dialog, IconButton, Spinner, shortTime, statusName } from './ui.tsx'
import { useDesk } from './context.ts'
import { client, message } from './state/session.ts'

const number = (n: number) => n.toLocaleString('zh-CN')
const keys = ['input', 'cacheRead', 'cacheWrite', 'output'] as const
const labels = { input: '输入', cacheRead: '缓存读取', cacheWrite: '缓存写入', output: '输出' }
function detail(u: Usage) {
  return keys
    .filter((k) => u[k])
    .map((k) => labels[k] + ' ' + number(u[k]!))
    .join(' · ')
}

function Totals({ report }: { report: UsageReport }) {
  const { models } = report
  const { home } = useDesk()
  const total = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
  let attempts = 0,
    missing = 0,
    partial = 0
  for (const row of models) {
    attempts += row.attempts
    missing += row.missing
    partial += row.partial
    for (const k of keys) total[k] += row.usage?.[k] ?? 0
  }
  const sum = tokens(total)
  return (
    <>
      <section className="usage-summary">
        <small>已报告的用量 · {number(attempts)} 次执行</small>
        <div>
          <strong>{sum ? number(sum) : '暂无数据'}</strong>
          {sum > 0 && ' tokens'}
        </div>
        {sum > 0 && (
          <>
            <div className="usage-bar" aria-hidden="true">
              {keys.map((k) => (
                <i className={k} key={k} style={{ flex: total[k] }} />
              ))}
            </div>
            <div className="usage-items">
              {keys
                .filter((k) => total[k] > 0)
                .map((k) => (
                  <span key={k}>
                    <i className={k} />
                    {labels[k]} {number(total[k])}
                  </span>
                ))}
            </div>
          </>
        )}
        {(!!missing || !!partial) && (
          <small>
            {[
              missing ? number(missing) + ' 次未报告' : '',
              partial ? number(partial) + ' 次仅报告部分用量' : '',
            ]
              .filter(Boolean)
              .join('，')}
            ，实际用量可能更高。
          </small>
        )}
      </section>
      <section>
        <h3>按模型</h3>
        {models.map((row) => {
          const m = home.models.find((m) => m.id === row.model)
          const u = row.usage
          const status = [
            row.attempts + ' 次执行',
            row.failed && row.failed + ' 次失败',
            row.stopped && row.stopped + ' 次停止',
            row.missing && row.missing + ' 次未报告',
            row.partial && row.partial + ' 次部分报告',
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <div key={row.model} className="usage-model">
              <div className="line">
                <b className="wrap">{m ? m.provider + ' / ' + m.name : row.model}</b>
                <span className="push" />
                <b>{u ? number(tokens(u)) : '未报告'}</b>
              </div>
              <small>{status}</small>
              {u && (
                <small>
                  {detail(u)}
                  {u.reasoning ? '（含推理 ' + number(u.reasoning) + '）' : ''}
                </small>
              )}
              {u?.cost != null && (
                <small>
                  {row.unpriced || row.missing || row.partial ? '已知部分' : '模型'}估算费用{' '}
                  {u.cost < 0.0001 ? '低于 $0.0001' : '$' + u.cost.toFixed(4)}
                </small>
              )}
            </div>
          )
        })}
      </section>
    </>
  )
}

export function UsagePanel() {
  const { modal, nav } = useDesk()
  const [days, range] = useState(7)
  const [error, warn] = useState('')
  const [refresh, update] = useState(0)
  const [report, show] = useState<UsageReport>()
  useEffect(() => {
    const abort = new AbortController()
    warn('')
    show(undefined)
    client
      .usage(days, abort.signal)
      .then((r) => {
        if (!abort.signal.aborted) show(r)
      })
      .catch((e) => {
        if (!abort.signal.aborted) warn(message(e))
      })
    return () => abort.abort()
  }, [refresh, days])
  return (
    <Dialog title="模型用量" close={() => modal()}>
      <div className="dialog-body usage">
        <div className="line">
          <select
            aria-label="用量统计范围"
            value={days}
            onChange={(e) => range(Number(e.target.value))}
          >
            <option value={1}>过去 24 小时</option>
            <option value={7}>过去 7 天</option>
            <option value={30}>过去 30 天</option>
            <option value={90}>过去 90 天</option>
          </select>
          <span className="push" />
          <IconButton label="刷新用量" onClick={() => update((n) => n + 1)}>
            <RefreshCw />
          </IconButton>
        </div>
        {error ? (
          <p className="error">{error}</p>
        ) : !report ? (
          <Spinner />
        ) : !report.models.length ? (
          <p className="muted">这段时间没有已结束的模型工作。本地工具不消耗模型用量。</p>
        ) : (
          <>
            <Totals report={report} />
            <section>
              <h3>最近执行</h3>
              {report.recent.map((run) => (
                <button
                  key={run.id}
                  className="pick-row"
                  onClick={() => {
                    modal()
                    nav(run.taskId)
                  }}
                >
                  <span>
                    {run.title}
                    <small>
                      {shortTime(run.finished!)} · 第 {run.attempt} 次尝试 · {statusName[run.status]}
                    </small>
                  </span>
                  <small>
                    {run.usage
                      ? (run.usage.partial ? '至少 ' : '') + number(tokens(run.usage)) + ' tokens'
                      : '未报告'}
                  </small>
                  <ChevronRight />
                </button>
              ))}
            </section>
          </>
        )}
        <small>
          只统计本机记录的模型执行，按结束时间归入区间。重试单独计入，复制历史不重复计量。费用为估算值，实际结算以服务方为准。
        </small>
      </div>
    </Dialog>
  )
}
