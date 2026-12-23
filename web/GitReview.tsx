import { tr } from './i18n/files.ts'
import { type CommonMessage, labelFor } from './i18n/common.ts'
import { useSelection } from './state/selection.ts'
import { useEffect, useState } from 'react'
import { ArrowLeft, Check, GitBranch, RefreshCw, FileDiff, ChevronRight } from 'lucide-react'
import { type Change, type Changes, type Patch, sideLabels } from '../src/protocol/changes.ts'
import type { Resource, Root } from '../src/protocol/views.ts'
import { Dialog, IconButton, Spinner } from './ui.tsx'
import { client, message } from './state/session.ts'

const labels: Record<string, CommonMessage> = {
  M: '修改',
  A: '新增',
  D: '删除',
  T: '类型变更',
  '?': '新增',
}
export function PatchView({ text, documentView = false }: { text: string; documentView?: boolean }) {
  let inHunk = false
  const rows = text.replace(/\n$/, '').split('\n')
  return (
    <pre className="patch-view" tabIndex={0} aria-label={tr('差异正文')}>
      {rows.map((line, i) => {
        const boundary = line.startsWith('@@')
        if (boundary) inHunk = true
        if (documentView) {
          if (!inHunk || line === '\\ No newline at end of file') return null
          const offset = boundary && line.match(/^@@ -(\d+)/)?.[1]
          if (offset) line = tr('第 {0} 行附近', Math.max(1, Number(offset)))
        }
        const style = boundary
          ? 'hunk'
          : !inHunk
            ? 'meta'
            : line.startsWith('+')
              ? 'plus'
              : line.startsWith('-')
                ? 'minus'
                : ''
        return (
          <span key={i} className={style}>
            {line}
            {'\n'}
          </span>
        )
      })}
    </pre>
  )
}

export default function GitReview({
  root,
  back,
  close,
  select,
}: {
  root: Root
  back: () => void
  close: () => void
  select: (r: Resource) => void
}) {
  const [data, list] = useState<Changes>()
  const [chosen, view] = useState<Change>()
  const [patch, show] = useState<Patch>()
  const [refresh, reload] = useState(0)
  const [problem, warn] = useState('')
  const { busy, choose } = useSelection(patch)
  const [query, find] = useState('')
  useEffect(() => {
    const ac = new AbortController()
    warn('')
    show(undefined)
    const request = chosen
      ? client.review(root.id, chosen, ac.signal).then((p) => {
          if (!ac.signal.aborted) show(p)
        })
      : client.changes(root.id, ac.signal).then((result) => {
          if (!ac.signal.aborted) list(result)
        })
    request.catch((e) => {
      if (!ac.signal.aborted) warn(message(e))
    })
    return () => ac.abort()
  }, [root.id, chosen, refresh])
  async function pin() {
    if (!patch || busy) return
    await choose(
      (signal) => client.capturePatch(root.id, patch, signal),
      (file) => {
        select(file)
        close()
      },
      warn,
    )
  }
  const items =
    data?.files.filter((f) => f.path.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ??
    []
  const current = chosen ? patch : data
  return (
    <Dialog
      title={tr('Git 改动')}
      wide
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="git-nav">
        <IconButton
          label={chosen ? tr('返回改动列表') : tr('返回工作目录')}
          disabled={busy}
          onClick={() => (chosen ? view(undefined) : back())}
        >
          <ArrowLeft />
        </IconButton>
        <span className="ellipsis" title={root.path}>
          {root.name}
        </span>
        {current && (
          <small className="ellipsis" title={current.head}>
            <GitBranch />
            {current.branch === '(detached)' ? current.head.slice(0, 10) : current.branch}
          </small>
        )}
        <span className="push" />
        <IconButton
          label={tr('刷新改动')}
          disabled={busy}
          onClick={() => {
            list(undefined)
            show(undefined)
            reload((x) => x + 1)
          }}
        >
          <RefreshCw />
        </IconButton>
      </div>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {!current && !problem && <Spinner />}
      {chosen ? (
        <>
          {patch && (
            <>
              <div className="git-title">
                <strong>
                  {sideLabels[patch.side]} · {patch.path}
                </strong>
                <span className="plus">+{patch.added}</span>
                <span className="minus">−{patch.deleted}</span>
              </div>
              <PatchView text={patch.text} />
              <small className="muted">
                {tr('将此版差异作为附件。不会修改目录或更改助手的目录访问范围。')}
              </small>
              <div className="actions">
                <button className="quiet" disabled={busy} onClick={() => view(undefined)}>
                  {tr('返回列表')}
                </button>
                <button className="primary" disabled={busy || !!problem} onClick={() => void pin()}>
                  {busy ? <Spinner /> : <Check />}
                  {tr('加入草稿')}
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        data && (
          <>
            {data.files.length > 8 && (
              <input
                aria-label={tr('筛选改动')}
                placeholder={tr('按路径筛选')}
                value={query}
                onChange={(e) => find(e.target.value)}
              />
            )}
            <div className="list-body git-list">
              {!data.files.length ? (
                <p className="muted">{tr('目录内没有可预览的改动。')}</p>
              ) : !items.length ? (
                <p className="muted">{tr('没有匹配的路径。')}</p>
              ) : null}
              {(['index', 'working', 'new'] as const).map((side) => {
                const rows = items.filter((f) => f.side === side)
                return rows.length ? (
                  <section key={side}>
                    <h3>
                      {sideLabels[side]} · {rows.length}
                    </h3>
                    {rows.map((f) => (
                      <button
                        key={f.path}
                        aria-label={sideLabels[side] + ' ' + f.path}
                        className="pick-row"
                        onClick={() => view(f)}
                      >
                        <FileDiff />
                        <span title={f.path} className="ellipsis">
                          {f.path}
                        </span>
                        <small>{labelFor(labels, f.status) ?? f.status}</small>
                        <ChevronRight />
                      </button>
                    ))}
                  </section>
                ) : null
              })}
            </div>
            {(!!data.omitted || data.more) && (
              <small className="muted">
                {data.more ? tr('只显示前 600 项。') : ''}
                {!!data.omitted && tr('另有 {0} 项隐藏、冲突或路径不支持。', data.omitted)}
              </small>
            )}
          </>
        )
      )}
    </Dialog>
  )
}
