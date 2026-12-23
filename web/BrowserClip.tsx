import { tr } from './i18n/devices.ts'
import { useEffect, useState } from 'react'
import type { Handoff } from '../src/browser/extract.ts'
import { Dialog, Spinner } from './ui.tsx'
import { message } from './state/session.ts'

function parse(data: Handoff | null) {
  if (
    !data ||
    !data.item ||
    typeof data.title !== 'string' ||
    data.title.length > 120 ||
    typeof data.source !== 'string' ||
    data.source.length > 1024 ||
    !/^https?:\/\//.test(data.source) ||
    typeof data.item.label !== 'string' ||
    data.item.label.length > 128 ||
    typeof data.item.data !== 'string' ||
    !data.item.data ||
    data.item.data.length > 256000 ||
    !['csv', 'txt'].includes(data.item.format)
  )
    throw Error(tr('无法读取摘录，可能已过期。请回到原页面重新摘录。'))
  return data
}

function toFile({ title, source, item }: Handoff) {
  const base = Array.from(
    title.replace(/[/\\:*?"<>|\u0000-\u001f\u202a-\u202e]/g, ' ').trim() || tr('网页摘录'),
  )
    .slice(0, 42)
    .join('')
  const csv = item.format === 'csv'
  return new File(
    [csv ? item.data : [title, source, '', item.data].join('\n')],
    base + '.' + item.format,
    { type: csv ? 'text/csv' : 'text/plain' },
  )
}

export function BrowserClip({ attach }: { attach: (file: File) => Promise<void> }) {
  const [shown, show] = useState(false)
  const [error, warn] = useState('')
  const [clip, preview] = useState<Handoff>()
  const [busy, saving] = useState(false)
  useEffect(() => {
    const hash = new URLSearchParams(location.hash.slice(1))
    const nonce = hash.get('clip')
    const bridge = hash.get('bridge') ?? ''
    if (!nonce || !/^[a-p]{32}$/.test(bridge) || location.hostname !== '127.0.0.1') return
    history.replaceState(null, '', location.pathname)
    show(true)
    let done = false
    const fail = () => warn(tr('摘录已过期或扩展不可用。请在原网页重新打开扩展。'))
    const timer = setTimeout(() => {
      done = true
      fail()
    }, 5000)
    try {
      chrome.runtime.sendMessage(bridge, { kind: 'take', nonce }, (value: Handoff | null) => {
        if (done) return
        clearTimeout(timer)
        if (chrome.runtime.lastError) return fail()
        try {
          preview(parse(value))
        } catch {
          fail()
        }
      })
    } catch {
      clearTimeout(timer)
      fail()
    }
    return () => {
      done = true
      clearTimeout(timer)
    }
  }, [])
  if (!shown) return null
  const close = () => {
    if (!busy) {
      preview(undefined)
      show(false)
    }
  }
  return (
    <Dialog title={tr('网页摘录')} close={close}>
      <div className="dialog-body">
        {clip ? (
          <>
            <strong className="wrap">{clip.title}</strong>
            <small className="wrap muted">{clip.source}</small>
            <span>
              {clip.item.label} · {clip.item.format.toUpperCase()}
            </span>
            <pre className="clip-preview" tabIndex={0}>
              {clip.item.data}
            </pre>
            <small className="muted">
              {tr('将添加为文件，保留草稿已有的内容。确认发送后，助手才能使用。')}
            </small>
          </>
        ) : (
          !error && <Spinner />
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="quiet" disabled={busy} onClick={close}>
            {tr('取消')}
          </button>
          {clip && (
            <button
              className="primary"
              disabled={busy}
              onClick={async () => {
                saving(true)
                try {
                  await attach(toFile(clip))
                  preview(undefined)
                  show(false)
                } catch (e) {
                  warn(message(e))
                } finally {
                  saving(false)
                }
              }}
            >
              {busy ? <Spinner /> : tr('加入草稿')}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
