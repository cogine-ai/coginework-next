import { assistantName } from '../i18n/labels.ts'
import { tr } from '../i18n/dialogs.ts'
import { Original } from '../Original.tsx'
import { useState, useEffect } from 'react'
import { FileClock, ArchiveRestore, Search } from 'lucide-react'
import type { TaskHit } from '../../src/protocol/views.ts'
import { shortTime, IconButton, Spinner, statusName } from '../ui.tsx'
import { useDesk } from '../context.ts'
import { message, client } from '../state/session.ts'
import { Page } from './Page.tsx'

export default function History({ archived }: { archived: boolean }) {
  const { nav, act, canEdit, home } = useDesk()
  const [original, view] = useState<TaskHit>()
  const [q, change] = useState('')
  const [hits, set] = useState<TaskHit[]>([])
  const [error, warn] = useState('')
  const [busy, loading] = useState(false)
  const [limit, more] = useState(60)
  const [hasMore, show] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    loading(true)
    const timer = setTimeout(
      async () => {
        try {
          let list: TaskHit[] = [],
            rest = true
          while (list.length < limit && rest) {
            const page = await client.list(q, archived, list.length, '', ac.signal)
            list = [...list, ...page.tasks]
            rest = page.hasMore
          }
          if (!ac.signal.aborted) {
            set(list)
            show(rest)
            warn('')
          }
        } catch (e) {
          if (!ac.signal.aborted) warn(message(e))
        } finally {
          if (!ac.signal.aborted) loading(false)
        }
      },
      q ? 160 : 0,
    )
    return () => {
      ac.abort()
      clearTimeout(timer)
    }
  }, [archived, q, limit, home.cursor])
  return (
    <Page title={original ? tr('原始对话') : archived ? tr('已归档') : tr('搜索任务')}>
      {original ? (
        <Original hit={original} back={() => view(undefined)} />
      ) : (
        <>
          <label className="search-box">
            <Search />
            <input
              autoFocus
              placeholder={tr('按标题或对话原文搜索')}
              value={q}
              onChange={(e) => {
                change(e.target.value)
                more(60)
              }}
            />
          </label>
          <div className="list-body">
            {hits.map((t) => (
              <div className="directory-row" key={t.id}>
                <button className="pick-row" onClick={() => nav(t.id, t.agentId)}>
                  <FileClock />
                  <span>
                    {t.title}
                    <small>
                      {assistantName(home.agents.find((a) => a.id === t.agentId))} ·{' '}
                      {tr(statusName[t.status])} · {shortTime(t.updated)}
                    </small>
                    {t.match && t.match.kind !== 'tasks' && (
                      <small className="search-excerpt">{t.match.excerpt}</small>
                    )}
                  </span>
                </button>
                {t.match?.kind === 'turns' && (
                  <button className="quiet" onClick={() => view(t)}>
                    {tr('查看原文')}
                  </button>
                )}
                {t.match?.kind === 'artifacts' && (
                  <button
                    className="quiet"
                    onClick={() => {
                      nav(t.id, t.agentId, { type: 'artifact', id: t.match!.id })
                    }}
                  >
                    {tr('打开成果')}
                  </button>
                )}
                {archived && canEdit && (
                  <IconButton
                    label={tr('恢复任务')}
                    onClick={() =>
                      act({ kind: 'task.update', taskId: t.id, archived: false }, tr('已恢复任务'))
                    }
                  >
                    <ArchiveRestore />
                  </IconButton>
                )}
              </div>
            ))}
            {busy ? (
              <Spinner />
            ) : error ? (
              <p className="error">{error}</p>
            ) : !hits.length ? (
              <p className="muted">
                {q
                  ? tr('未找到匹配任务')
                  : archived
                    ? tr('还没有归档任务。')
                    : tr('开始第一项工作后，就能在这里查找。')}
              </p>
            ) : null}
            {hasMore && (
              <button className="quiet" onClick={() => more((v) => v + 60)}>
                {tr('加载更多')}
              </button>
            )}
          </div>
        </>
      )}
    </Page>
  )
}
