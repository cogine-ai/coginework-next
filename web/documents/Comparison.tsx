import { tr } from '../i18n/files.ts'
import { useEffect, useState } from 'react'
import type { Change } from 'diff'
import type { Edition } from '../../src/protocol/views.ts'
import { client, message } from '../state/session.ts'
import { Spinner } from '../ui.tsx'

export function Comparison({
  before,
  after,
  label,
}: {
  before: Edition
  after: string
  label: string
}) {
  const [changes, show] = useState<Change[]>()
  const [error, warn] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let worker: Worker | undefined
    show(undefined)
    warn('')
    void client
      .preview(before.resource.id, 0, controller.signal)
      .then((previous) => {
        if (controller.signal.aborted) return
        if (previous.kind !== 'text' || previous.text.length !== previous.count)
          return warn(tr('长文档请下载原件后比较。'))
        worker = new Worker(new URL('./compare.worker.ts', import.meta.url), { type: 'module' })
        worker.onerror = (event) => {
          event.preventDefault()
          if (!controller.signal.aborted) warn(tr('暂时无法比较，请关闭后重试。'))
          worker?.terminate()
        }
        worker.onmessage = ({ data }: { data: Change[] | null }) => {
          if (!controller.signal.aborted) {
            if (data) show(data)
            else warn(tr('差异过大，请下载原件后比较。'))
          }
          worker?.terminate()
        }
        worker.postMessage({ before: previous.text, after })
      })
      .catch((e) => {
        if (!controller.signal.aborted) warn(message(e))
      })
    return () => {
      controller.abort()
      worker?.terminate()
    }
  }, [before.resource.id, after])
  if (error) return <p className="error">{error}</p>
  if (!changes) return <Spinner />
  return (
    <>
      <div className="compare-keys">
        <span>{tr('− 第 {0} 版', before.version)}</span>
        <span>＋ {label}</span>
        {changes.every((d) => !d.added && !d.removed) && <small>{tr('正文相同')}</small>}
      </div>
      <pre className="diff">
        {changes.map((d, i) => (
          <span key={i} className={d.removed ? 'removed' : d.added ? 'added' : ''}>
            {d.value}
          </span>
        ))}
      </pre>
    </>
  )
}
