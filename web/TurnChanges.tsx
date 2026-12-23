import { tr } from './i18n/files.ts'
import { useState, useLayoutEffect, useRef } from 'react'
import { FileDiff, Undo2, ArrowUpRight } from 'lucide-react'
import type { Turn, Artifact } from '../src/protocol/views.ts'
import { appliedFiles, WrittenChanges } from './OriginalChanges.tsx'
import { useDesk } from './context.ts'

export function TurnChanges({ turn, artifacts }: { turn: Turn; artifacts: Artifact[] }) {
  const { tool, item, canEdit, act } = useDesk()
  const [confirm, setConfirm] = useState<string>()
  const [expanded, expand] = useState(false)
  const controls = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (confirm) controls.current?.scrollIntoView({ block: 'nearest' })
  }, [confirm])
  const rows = artifacts.flatMap((file) => {
    const current = file.editions.findLast((e) => e.turnId === turn.id && e.attempt === turn.attempt)
    if (!current || current.version === 1) return []
    const prior = file.editions.findLast(
      (e) => e.version < current.version && (e.turnId !== turn.id || e.attempt !== turn.attempt),
    )
    if (!prior) return []
    return [{ file, prior, current }]
  })
  const written = appliedFiles(turn)
  // A spoken reversal owns the review, even if this summary was already open.
  const linked =
    expanded && written.length
      ? item?.turns.findLast(
          (t) =>
            t.status === 'done' &&
            t.reversal?.turnId === turn.id &&
            t.reversal.members.some((m) => !m.verified),
        )
      : undefined
  if (!turn.finished || (!turn.workspace?.length && !rows.length && !written.length)) return null
  return (
    <details className="turn-changes" onToggle={(e) => expand(e.currentTarget.open)}>
      <summary>
        {tr(
          '本轮变更 · {0} 份',
          written.length + rows.length + (turn.workspace ?? []).reduce((n, w) => n + w.files.length, 0),
        )}
      </summary>
      {expanded &&
        (linked ? (
          <button
            className="secondary"
            onClick={() => {
              const target = document.getElementById('original-group-' + linked.id)
              target?.focus({ preventScroll: true })
              target?.scrollIntoView({ block: 'center' })
            }}
          >
            {tr('继续核对撤销差异')}
          </button>
        ) : (
          <WrittenChanges turn={turn} entries={written} />
        ))}
      {rows.map(({ file, prior, current }) => {
        const undo =
          canEdit && !item?.task.active && !item?.task.archived && current.version === file.version
        return (
          <div className="turn-change" key={file.id}>
            <strong className="ellipsis">{file.name}</strong>
            <div className="actions">
              <button
                className="quiet"
                onClick={() => tool({ type: 'artifact', id: file.id, version: prior.version })}
              >
                <FileDiff />
                {tr('对照第 {0} 版', prior.version)}
              </button>
              <button
                className="quiet"
                onClick={() => tool({ type: 'artifact', id: file.id, version: current.version })}
              >
                {tr('第 {0} 版', current.version)}
                <ArrowUpRight />
              </button>
              {undo && confirm !== file.id && (
                <button className="quiet" onClick={() => setConfirm(file.id)}>
                  <Undo2 />
                  {tr('撤销助手改动')}
                </button>
              )}
            </div>
            {undo && confirm === file.id && (
              <>
                <p>
                  {tr(
                    '将第 {0} 版另存为新版本。已保存的历史、导出文件和外部操作都会保留。',
                    prior.version,
                  )}
                </p>
                <div className="actions" ref={controls}>
                  <button className="secondary" onClick={() => setConfirm(undefined)}>
                    {tr('取消')}
                  </button>
                  <button
                    className="primary"
                    onClick={() => {
                      act(
                        {
                          kind: 'artifact.undo',
                          taskId: turn.taskId,
                          turnId: turn.id,
                          artifactId: file.id,
                          version: current.version,
                        },
                        tr('已恢复为新版本'),
                      )
                      setConfirm(undefined)
                    }}
                  >
                    {tr('确认恢复')}
                  </button>
                </div>
              </>
            )}
          </div>
        )
      })}
      {turn.workspace?.map((w) => (
        <div key={w.rootId} className="turn-change">
          <strong>{tr('{0} · 本轮期间的目录变化', w.name)}</strong>
          <small>
            {tr('可能包含其他人的改动。{0}', w.limited ? tr('部分路径未纳入或无法比较。') : '')}
          </small>
          {w.files.map((f) => (
            <div key={f.path}>
              <button
                disabled={!f.patch}
                className="quiet"
                onClick={() => f.patch && tool({ type: 'resource', resource: f.patch })}
              >
                <FileDiff />
                <span className="ellipsis">{f.path}</span>
                <small>
                  {
                    {
                      added: tr('新增'),
                      removed: tr('移除'),
                      modified: tr('修改'),
                      unavailable: tr('未比较'),
                    }[f.status]
                  }
                </small>
              </button>
              {f.counterpart && (
                <small className="wrap">{tr('与「{0}」内容相同，可能改过名。', f.counterpart)}</small>
              )}
              {f.beforeFile && (
                <button
                  className="quiet"
                  onClick={() => tool({ type: 'resource', resource: f.beforeFile! })}
                >
                  {tr('查看改前副本')}
                </button>
              )}
            </div>
          ))}
        </div>
      ))}
    </details>
  )
}
