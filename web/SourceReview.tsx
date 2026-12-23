import { tr } from './i18n/files.ts'
import { useEffect, useState } from 'react'
import { diffLines } from 'diff'
import { Download } from 'lucide-react'
import { RemoteError, type Preview } from '../src/protocol/client.ts'
import type { Resource } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'
import { Dialog, sizeText, Spinner } from './ui.tsx'

export type Review = { original: Resource; latest?: Resource; problem?: string }
export async function checkSource(original: Resource): Promise<Review | undefined> {
  if (!original.path || !original.rootId) return
  try {
    const latest = await client.capture(original.rootId, original.path)
    if (latest.hash !== original.hash) return { original, latest }
  } catch (error) {
    if (error instanceof RemoteError && [400, 404, 409, 410, 413].includes(error.status))
      return { original, problem: message(error) }
    throw error
  }
}

const lines = (p: Preview) =>
  p.kind === 'table' ? p.rows.map((row) => row.join(' · ')).join('\n') : p.text
function Changes({ before, after }: { before: Resource; after: Resource }) {
  const [state, set] = useState<{ diff?: ReturnType<typeof diffLines>; more?: boolean }>()
  const images = before.mime.startsWith('image/') && after.mime.startsWith('image/')
  useEffect(() => {
    if (images) return
    const abort = new AbortController()
    Promise.all([before, after].map((ref) => client.preview(ref.id, 0, abort.signal)))
      .then(([a, b]) => {
        if (!a || !b || abort.signal.aborted) return
        const partial = (p: Preview) => p.count > (p.kind === 'table' ? p.rows.length : p.text.length)
        const prev = lines(a),
          next = lines(b)
        set({
          diff:
            prev.length + next.length <= 130000
              ? diffLines(prev, next, { timeout: 35, maxEditLength: 1000 })
              : undefined,
          more: partial(a) || partial(b),
        })
      })
      .catch(() => {
        if (!abort.signal.aborted) set({})
      })
    return () => abort.abort()
  }, [before, after, images])
  if (images)
    return (
      <div className="fields">
        {[before, after].map((file, i) => (
          <img
            key={file.id}
            className="source-image"
            src={client.asset(file.id, true)}
            alt={i ? tr('当前图片') : tr('原图片')}
          />
        ))}
      </div>
    )
  if (!state)
    return (
      <p>
        <Spinner />
        {tr(' 正在比对内容')}
      </p>
    )
  if (!state.diff?.some((d) => d.added || d.removed))
    return <p className="muted">{tr('两个文件的内容校验值不同，预览无法显示差异。可下载原件对照。')}</p>
  return (
    <>
      <pre className="diff source-diff">
        {state.diff.map((d, i) => (
          <span key={i} className={d.removed ? 'removed' : d.added ? 'added' : ''}>
            {d.removed ? '− ' : d.added ? '+ ' : ''}
            {d.value}
          </span>
        ))}
      </pre>
      {state.more && <small>{tr('仅比较了可预览部分，请下载完整内容核对。')}</small>}
    </>
  )
}
export function SourceReview({
  review,
  choose,
  close,
}: {
  review: Review
  choose: (file: Resource) => void
  close: () => void
}) {
  const { original, latest, problem } = review
  return (
    <Dialog title={latest ? tr('源文件已修改') : tr('无法核对源文件')} close={close}>
      <p>
        {original.path}
        {tr(' · 消息尚未发送。')}
        {problem}
      </p>
      <div className="fields">
        {[original, latest].map(
          (ref, i) =>
            ref && (
              <a key={ref.id} href={client.asset(ref.id)} download={ref.name} className="secondary">
                <Download />
                {i ? tr('当前文件') : tr('添加时的版本')} · {sizeText(ref.size)}
              </a>
            ),
        )}
      </div>
      {latest && <Changes before={original} after={latest} />}
      <div className="actions">
        <button className="quiet" onClick={close}>
          {tr('返回草稿')}
        </button>
        <button className={latest ? 'secondary' : 'primary'} onClick={() => choose(original)}>
          {tr('保留原版')}
        </button>
        {latest && (
          <button className="primary" onClick={() => choose(latest)}>
            {tr('使用新版')}
          </button>
        )}
      </div>
    </Dialog>
  )
}
