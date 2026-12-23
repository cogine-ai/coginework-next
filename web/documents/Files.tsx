import { tr } from '../i18n/files.ts'
import { useEffect, useState } from 'react'
import { Link2, FileStack, ChevronRight, FolderOpen } from 'lucide-react'
import type { Artifact, Resource } from '../../src/protocol/views.ts'
import { useDesk } from '../context.ts'
import { client, message } from '../state/session.ts'
import { FileIcon, Spinner, sizeText } from '../ui.tsx'
import { ResultFile } from '../Timeline.tsx'

function useLibrary(kind: 'files' | 'results') {
  const { item } = useDesk()
  const [pageCount, expand] = useState(1)
  const [state, set] = useState<{ files: Resource[]; artifacts: Artifact[]; more: boolean }>()
  const [problem, warn] = useState('')
  const [loading, busy] = useState(false)
  useEffect(() => {
    if (!item) return
    const ac = new AbortController()
    async function load(task: string) {
      const files: Resource[] = [],
        artifacts: Artifact[] = []
      let before: number | undefined
      busy(true)
      for (let i = 0; i < pageCount; i++) {
        const page = await client.library(task, kind, before, ac.signal)
        if (ac.signal.aborted) return
        before = page.before
        files.push(...page.files)
        artifacts.push(...page.artifacts)
        if (!before) break
      }
      set({ files, artifacts, more: !!before })
      warn('')
    }
    void load(item.task.id)
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
      .finally(() => {
        if (!ac.signal.aborted) busy(false)
      })
    return () => ac.abort()
  }, [kind, item?.task.id, item?.cursor, pageCount])
  return {
    state,
    problem,
    more: state?.more && (
      <button className="quiet" disabled={loading} onClick={() => expand((n) => n + 1)}>
        {loading ? <Spinner /> : kind === 'files' ? tr('更多资料') : tr('更多成果')}
      </button>
    ),
  }
}
export function Files() {
  const { item, home, tool, modal, canEdit } = useDesk()
  const inputs = useLibrary('files'),
    outputs = useLibrary('results')
  const files = inputs.state?.files ?? []
  const error = inputs.problem || outputs.problem
  const artifacts = outputs.state?.artifacts ?? item?.artifacts ?? []
  return (
    <div className="panel-body files-list">
      <h3>
        <FileStack />
        {tr('工作成果')}
      </h3>
      {artifacts.length ? (
        artifacts.map((a) => <ResultFile key={a.id} file={a} />)
      ) : (
        <p className="muted">{tr('生成的文档、表格和设计会保存在这里。')}</p>
      )}
      {outputs.more}
      <h3>
        <FolderOpen />
        {tr('参考资料')}
        {canEdit && !item?.task.legacy && !item?.task.archived && (
          <button className="quiet" onClick={() => modal('sources')}>
            <Link2 />
            {tr('外部事项')}
          </button>
        )}
      </h3>
      {item?.task.roots.map((id) => (
        <div className="pick-row" key={id}>
          <FolderOpen />
          <span>
            {home.roots.find((r) => r.id === id)?.name}
            <small>{home.roots.find((r) => r.id === id)?.path}</small>
          </span>
        </div>
      ))}
      {error && <p className="error">{error}</p>}
      {files.map((r) => (
        <button
          key={r.id}
          className="pick-row"
          title={r.path ?? r.name}
          onClick={() => tool({ type: 'resource', resource: r })}
        >
          <FileIcon file={r} />
          <span>
            {r.name}
            <small>
              {r.path
                ? (home.roots.find((root) => root.id === r.rootId)?.name ?? tr('原目录')) +
                  ' / ' +
                  r.path +
                  ' · '
                : ''}
              {sizeText(r.size)} · {r.hash.slice(0, 7)}
            </small>
          </span>
          <ChevronRight />
        </button>
      ))}
      {inputs.more}
      {inputs.state && !files.length && !item?.task.roots.length && (
        <p className="muted">{tr('在输入框中添加文件，随消息一起发送。')}</p>
      )}
    </div>
  )
}
