import { coverageText } from './i18n/receipts.ts'
import { tr } from './i18n/workspace.ts'
import { language } from './i18n/language.ts'
import { diffLines } from 'diff'
import { useEffect, useState } from 'react'
import { ArrowUpRight, Link2, RefreshCw, Unlink, Plus } from 'lucide-react'
import {
  type Snapshot,
  type Reference,
  referenceLabel,
  parseIssue,
} from '../src/protocol/references.ts'
import { envelope } from '../src/protocol/envelope.ts'
import type { Resource } from '../src/protocol/views.ts'
import { useDesk } from './context.ts'
import { client, message } from './state/session.ts'
import { Dialog, Spinner } from './ui.tsx'
import './styles/references.css'

const status = { open: '开放', closed: '已关闭', merged: '已合并', unknown: '状态未知' } as const
const date = (s: Snapshot) => new Date(s.checked).toLocaleString(language(), { hour12: false })
function excerpt(text: string) {
  const marker = tr('\n\n## 正文\n\n')
  const index = text.indexOf(marker)
  return index < 0 ? text : text.slice(index + marker.length)
}
function comparable(source: Snapshot, body: string) {
  return [source.title, tr(status[source.state]), coverageText(source), body].join('\n')
}
function Detail({
  source,
  previous,
  attach,
}: {
  source: Snapshot
  previous?: Snapshot
  attach: (file: Resource) => void
}) {
  const [comparison, diff] = useState<ReturnType<typeof diffLines>>()
  const [full, complete] = useState(false)
  const [text, show] = useState('')
  const [error, warn] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void client
      .preview(source.id, 0, controller.signal)
      .then((p) => {
        if (p.kind === 'text' && !controller.signal.aborted) {
          show(excerpt(p.text))
          complete(p.text.length === p.count)
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(message(e))
      })
    return () => controller.abort()
  }, [source.id])
  async function compare() {
    if (!previous) return
    if (comparison) {
      diff(undefined)
      return
    }
    try {
      warn('')
      const old = await client.preview(previous.id)
      if (!full || old.kind !== 'text' || old.count !== old.text.length)
        throw Error(tr('正文较长，请下载两份副本后再比较。'))
      const changes = diffLines(comparable(previous, excerpt(old.text)), comparable(source, text), {
        timeout: 60,
        maxEditLength: 600,
      })
      if (!changes) throw Error(tr('差异较大，请下载两份副本后再比较。'))
      diff(changes)
    } catch (e) {
      warn(message(e))
    }
  }
  return (
    <div className="reference-detail">
      <p>{coverageText(source)}</p>
      <small>{tr('核对于 {0} · {1}', date(source), source.resource.hash.slice(0, 8))}</small>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      {previous && (
        <button className="quiet" disabled={!text} onClick={() => void compare()}>
          {comparison ? tr('显示正文') : tr('与上次核对比较')}
        </button>
      )}
      {comparison ? (
        <pre className="diff" aria-label={tr('来源变化')} tabIndex={0}>
          {comparison.some((p) => p.added || p.removed)
            ? comparison.map((change, i) => (
                <span key={i} className={change.added ? 'added' : change.removed ? 'removed' : ''}>
                  {change.value}
                </span>
              ))
            : tr('标题、状态与已获取的正文和讨论没有变化。')}
        </pre>
      ) : (
        <pre tabIndex={0}>
          {text.slice(0, 2600) || (!error && tr('正在读取本机副本…'))}
          {text.length > 2600 || (!full && text)
            ? tr('\n…（仅预览开头，下载可查看此次读取的完整副本）')
            : ''}
        </pre>
      )}
      <div className="reference-row">
        <a href={client.asset(source.id)} download={source.resource.name}>
          {tr('下载副本')}
        </a>
        <span className="push" />
        <button className="primary" onClick={() => attach(source.resource)}>
          <Plus />
          {tr('加入草稿')}
        </button>
      </div>
    </div>
  )
}

export default function References({ attach }: { attach: (file: Resource) => void }) {
  const { home, owner, item, modal, session } = useDesk()
  const taskId = item?.task.id
  const [url, change] = useState('')
  const [rows, set] = useState<Reference[]>([])
  const [selected, pick] = useState<string>()
  const [expanded, expand] = useState<string>()
  const [adding, newLink] = useState(false)
  const [sample, show] = useState<Snapshot>()
  const [error, warn] = useState('')
  const [busy, work] = useState(false)
  const [refresh, reload] = useState(0)
  const [loading, wait] = useState(!!taskId)
  useEffect(() => {
    if (!taskId) return
    const controller = new AbortController()
    void client
      .references(taskId, controller.signal)
      .then((next) => {
        if (!controller.signal.aborted) {
          set(next)
          wait(false)
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          wait(false)
          warn(message(e))
        }
      })
    return () => controller.abort()
  }, [taskId, refresh, item?.cursor])
  async function read(input: string) {
    const parsed = parseIssue(input)
    if (!parsed) return warn(tr('请粘贴 GitHub Issue 或 PR 完整链接。'))
    const old = rows.find((r) => r.latest.item.url === parsed.url)
    if (busy || loading) return
    work(true)
    warn('')
    if (!taskId) show(undefined)
    const cmd = envelope(home, {
      kind: 'source.read',
      url: parsed.url,
      revision: old?.revision ?? 0,
      taskId,
    })
    try {
      const result = await client.dispatch(cmd).catch(async (error) => {
        const known = await client.reconcile(cmd).catch(() => undefined)
        if (known?.state === 'accepted') return known.receipt
        throw error
      })
      if (!taskId) show(await client.snapshot(result.entityId!))
      change('')
      newLink(false)
      expand(old?.id)
      pick(result.entityId)
      session.refresh()
    } catch (e) {
      warn(message(e))
    } finally {
      work(false)
      reload((n) => n + 1)
    }
  }
  async function unbind(r: Reference) {
    work(true)
    warn('')
    try {
      await client.dispatch(
        envelope(home, { kind: 'source.detach', taskId: r.taskId, id: r.id, revision: r.revision }),
      )
      session.refresh()
    } catch (e) {
      warn(message(e))
    } finally {
      work(false)
      reload((n) => n + 1)
    }
  }
  return (
    <Dialog title={tr('外部事项')} close={() => modal()}>
      <div className="dialog-body">
        {owner ? (
          rows.length && !adding ? (
            <button className="quiet" onClick={() => newLink(true)}>
              <Plus />
              {tr('关联另一事项')}
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void read(url)
              }}
            >
              <label className="field">
                {tr('GitHub Issue 或 PR 链接')}
                <input
                  type="url"
                  required
                  value={url}
                  placeholder="https://github.com/owner/repo/issues/42"
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <div className="reference-row">
                <small>{tr('只核对公开内容，不会在原页面发言。')}</small>
                <span className="push" />
                <button className="secondary" type="submit" disabled={!url.trim() || busy || loading}>
                  <Link2 />
                  {taskId ? tr('核对并关联') : tr('核对来源')}
                </button>
              </div>
            </form>
          )
        ) : (
          <p className="muted">{tr('选择主机已核对的副本，或在主机添加新来源。')}</p>
        )}
        {(busy || loading) && (
          <div className="line">
            <Spinner />
            {busy ? tr('正在更新来源…') : tr('正在读取关联…')}
          </div>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {!taskId && sample && (
          <section className="reference-item">
            <h3>{sample.title}</h3>
            <a href={sample.item.url} target="_blank" rel="noopener noreferrer">
              {referenceLabel(sample)}
              <ArrowUpRight />
            </a>
            <Detail key={sample.id} source={sample} attach={attach} />
          </section>
        )}
        {taskId && !loading && !rows.length && (
          <p className="muted">{tr('当前任务还没有关联的事项。')}</p>
        )}
        {rows.map((row, index) => {
          const all = [row.latest, ...row.history]
          const chosen = all.find((r) => r.id === selected) ?? row.latest
          const opened = expanded === row.id || (!expanded && index === 0)
          if (!opened)
            return (
              <button className="pick-row" key={row.id} onClick={() => expand(row.id)}>
                <Link2 />
                <span>
                  {row.latest.title}
                  <small>
                    {referenceLabel(row.latest)} ·{' '}
                    {row.active ? tr(status[row.latest.state]) : tr('已解除关联')}
                  </small>
                </span>
              </button>
            )
          return (
            <section className="reference-item" key={row.id}>
              <div className="reference-row">
                <a href={row.latest.item.url} rel="noopener noreferrer" target="_blank">
                  {referenceLabel(row.latest)}
                  <ArrowUpRight />
                </a>
                <span className="push" />
                <small>
                  {row.active
                    ? (chosen.id === row.latest.id ? '' : tr('当时')) + tr(status[chosen.state])
                    : tr('已解除关联')}
                </small>
              </div>
              <h3>{chosen.title}</h3>
              {owner && (
                <div className="reference-row">
                  <button
                    className="secondary"
                    disabled={busy}
                    onClick={() => void read(row.latest.item.url)}
                  >
                    <RefreshCw />
                    {row.active ? tr('重新核对') : tr('重新关联')}
                  </button>
                  {row.active && (
                    <button className="quiet" disabled={busy} onClick={() => void unbind(row)}>
                      <Unlink />
                      {tr('解除关联')}
                    </button>
                  )}
                </div>
              )}
              {all.length > 1 && (
                <select
                  aria-label={tr('选择副本 {0}', referenceLabel(row.latest))}
                  value={chosen.id}
                  onChange={(e) => pick(e.target.value)}
                >
                  {all.map((s, i) => (
                    <option key={s.id} value={s.id}>
                      {i ? tr('历史') : tr('最近')} · {date(s)} · {s.resource.hash.slice(0, 7)}
                    </option>
                  ))}
                </select>
              )}
              <Detail
                key={chosen.id}
                source={chosen}
                previous={all[all.indexOf(chosen) + 1]}
                attach={attach}
              />
            </section>
          )
        })}
        <small>
          {tr(
            '只有加入草稿并发送的副本才会随消息提交。{0}',
            taskId ? tr('不会自动刷新，解除关联后仍可查看原件。') : tr('新任务会自动关联所选事项。'),
          )}
        </small>
      </div>
    </Dialog>
  )
}
