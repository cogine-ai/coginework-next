import { useDesk } from '../context.ts'
import { scope } from '../state/drafts.ts'
import { pageJournal } from './page-progress.ts'
import { useEffect, useRef, useState } from 'react'
import { RotateCcw, CodeXml, Play } from 'lucide-react'
import type { PageAddress, PageEntries, PageTrial, PageCarry } from '../../src/protocol/page.ts'
import { client, message } from '../state/session.ts'
import { mountPage } from './page-frame.ts'

function TrialRecord({ trial }: { trial: PageTrial }) {
  if (trial.state === 'opened') return null
  const pending = trial.pending && <span> · 尚需核对 {trial.pending}</span>
  const observation = trial.sample ? (
    <span>
      {' '}
      · 操作前「{trial.sample.before}」，操作后「{trial.sample.after}」
      {trial.sample.onReopen !== undefined && <>，重新打开后「{trial.sample.onReopen}」</>}
    </span>
  ) : trial.observed ? (
    <span> · 试用时看到「{trial.observed}」</span>
  ) : null
  // The generating client may have been headless. Its old connection state
  // says nothing about the reader who is now looking at this edition.
  if (trial.state === 'unavailable') {
    return (
      <details className="page-check">
        <summary>上次自动试用未完成{pending}</summary>
        当时的提示 <q>{trial.detail}</q>
        {observation}
      </details>
    )
  }
  const label =
    trial.state === 'passed'
      ? '试用通过'
      : trial.state === 'observed'
        ? '已操作，尚未核对'
        : '试用遇到问题'
  return (
    <small className="page-check">
      {label} · {trial.detail}
      {observation}
      {pending}
    </small>
  )
}

export function Interactive({
  html,
  artifactId,
  version,
  trial,
}: PageAddress & { html: string; trial?: PageTrial }) {
  const host = useRef<HTMLDivElement>(null)
  const [source, showSource] = useState(false)
  const [carry, offer] = useState<PageCarry>()
  const [pending, confirm] = useState(false)
  const [load, reload] = useState(0)
  const [error, warn] = useState('')
  const [progress, report] = useState('正在打开…')
  const [saving, busy] = useState(false)
  const [saved, remember] = useState(false)
  const [checkpoint, stamp] = useState(0)
  const space = scope(useDesk().home)
  useEffect(() => {
    if (source) return
    const ac = new AbortController()
    const current = pageJournal(client, space, { artifactId, version })
    let writer: ReturnType<typeof current.connect> | undefined
    let close: (() => void) | undefined
    const alive = () => !ac.signal.aborted
    const show = (entries: PageEntries, from?: number) => {
      if (!alive()) return
      remember(entries.length > 0)
      report(
        from
          ? '已接续第 ' + from + ' 版 · 已保存个人进度'
          : entries.length
            ? '已保存个人进度'
            : '仅保存本页的个人进度',
      )
    }
    warn('')
    offer(undefined)
    stamp(0)
    report('正在打开…')
    busy(false)
    remember(false)
    confirm(false)
    void current
      .open(ac.signal)
      .then((result) => {
        if (!alive() || !host.current) return
        if (result.carry) {
          offer(result.carry)
          report('请核对上版进度')
          return
        }
        stamp(result.revision)
        let changed = false
        writer = current.connect(result.revision, (e) => {
          if (!alive()) return
          changed = true
          busy(e.type === 'saving')
          if (e.type === 'saving') report('正在保存…')
          else if (e.type === 'failed') {
            report('进度未保存')
            warn(e.reason)
          } else {
            stamp(e.result.revision)
            show(e.result.entries)
          }
        })
        close = mountPage(host.current, html, result.entries, {
          progress: writer.port,
          ready: () => {
            if (!changed) show(result.entries, result.resumedFrom)
          },
          error: (why) => {
            warn(why)
            report('页面需要检查')
          },
        })
      })
      .catch((e) => {
        if (alive()) {
          warn(message(e))
          report('进度读取失败')
        }
      })
    return () => {
      ac.abort()
      close?.()
      writer?.close()
    }
  }, [space, artifactId, version, html, load, source])
  async function decide(choice: 'copy' | 'empty') {
    if (!carry || saving) return
    busy(true)
    warn('')
    try {
      await client.pageProgress(
        { artifactId, version },
        { choice, from: carry.from, revision: carry.revision },
      )
      reload((n) => n + 1)
    } catch (error) {
      warn(message(error))
    } finally {
      busy(false)
    }
  }
  async function clear() {
    busy(true)
    try {
      await client.pageProgress({ artifactId, version }, { revision: checkpoint, entries: [] })
      confirm(false)
      reload((n) => n + 1)
    } catch (e) {
      warn(message(e))
    } finally {
      busy(false)
    }
  }
  return (
    <section className="interactive-page">
      <div className="page-options" data-saved-revision={checkpoint}>
        <span role="status">{source ? 'HTML 源码' : progress}</span>
        {!source && saved && !pending && (
          <button className="quiet" disabled={saving} onClick={() => confirm(true)}>
            <RotateCcw />
            重置
          </button>
        )}
        {pending && !source ? (
          <>
            <button className="quiet" disabled={saving} onClick={() => confirm(false)}>
              取消
            </button>
            <button className="quiet" disabled={saving} onClick={() => void clear()}>
              清空本版进度
            </button>
          </>
        ) : (
          <button className="quiet" disabled={saving} onClick={() => showSource(!source)}>
            {source ? (
              <>
                <Play />
                运行
              </>
            ) : (
              <>
                <CodeXml />
                源码
              </>
            )}
          </button>
        )}
      </div>
      {trial && <TrialRecord key={version} trial={trial} />}
      {!!error && !source && (
        <div role="alert" className="page-warning">
          {error}{' '}
          <button className="quiet" disabled={saving} onClick={() => reload((n) => n + 1)}>
            重新打开
          </button>
        </div>
      )}
      {!source && carry && (
        <div role="group" aria-label="接续个人进度" className="page-carry">
          <strong>沿用第 {carry.from} 版的进度吗？</strong>
          <p>{carry.detail}</p>
          <p>沿用会复制原值，不做换算。旧版保留独立记录。</p>
          <div className="actions">
            <button className="secondary" disabled={saving} onClick={() => void decide('empty')}>
              本版从头开始
            </button>
            <button className="quiet" disabled={saving} onClick={() => void decide('copy')}>
              {carry.rename ? '确认对应并沿用原值' : '确认沿用原值'}
            </button>
          </div>
        </div>
      )}
      {source ? (
        <pre className="document-text">{html}</pre>
      ) : (
        <div className={carry ? '' : 'page-host'} ref={host} />
      )}
    </section>
  )
}
