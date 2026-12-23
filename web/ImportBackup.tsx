import { useRef, useState } from 'react'
import { ArrowRight, FileArchive, ArchiveRestore, CheckCircle2 } from 'lucide-react'
import type { ImportPreview } from '../src/protocol/import.ts'
import { useDesk } from './context.ts'
import { client, message } from './state/session.ts'
import { Dialog, Spinner, sizeText } from './ui.tsx'

export function ImportBackup() {
  const { modal, nav, session } = useDesk()
  const [file, choose] = useState<File>()
  const [source, setSource] = useState('旧版 CogineWork')
  const [space, setSpace] = useState('个人')
  const [withMemory, include] = useState(false)
  const [report, show] = useState<ImportPreview>()
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const done = report?.mode === 'applied'
  const edit = () => {
    show(undefined)
    warn('')
  }
  const close = () => {
    if (!busy) modal()
  }
  const canImport =
    !!report && (Object.values(report.added).some((n) => n > 0) || report.attachments.repairedTasks > 0)
  async function read() {
    if (!file || busy || done || !source.trim() || !space.trim()) return
    lock(true)
    warn('')
    const ticket = report?.ticket
    try {
      const next = await client
        .importBackup(file, { source, space, withMemory }, ticket)
        .catch(async (error) => {
          if (ticket) {
            const known = await client.importResult(ticket).catch(() => null)
            if (known) return known
          }
          throw error
        })
      show(next)
      if (next.mode === 'applied') session.refresh()
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  return (
    <Dialog title={done ? '已导入旧版工作' : report ? '核对导入内容' : '导入旧版工作'} close={close}>
      <div className="dialog-body import-backup">
        {!report && (
          <p className="muted">
            选择旧版 CogineWork 在本机导出的 ZIP 备份。原有记录会保留，重名助手按来源区分。
          </p>
        )}
        <input
          hidden
          type="file"
          accept=".zip,application/zip"
          aria-label="选择旧版备份"
          ref={input}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) {
              choose(f)
              edit()
            }
            e.target.value = ''
          }}
        />
        <button
          className="pick-row backup-choice"
          disabled={busy || !!report}
          onClick={() => input.current?.click()}
        >
          {done ? <CheckCircle2 /> : <FileArchive />}
          <span className="ellipsis">
            {file?.name ?? '选择 ZIP 备份'}
            <small>
              {report
                ? report.source + ' / ' + report.space
                : file
                  ? sizeText(file.size) + ' · 点此更换'
                  : '仅在本地主机处理 · 最大 512 MB'}
            </small>
          </span>
        </button>
        {report ? (
          <>
            <dl className="import-counts">
              {[
                ['新增助手', report.added.agents],
                ['工作记录', report.added.tasks],
                ['可见对话轮次', report.added.turns],
                ['输入附件', report.attachments.inputs],
                ['交付原件', report.attachments.outputs],
                ['补齐附件的任务', report.attachments.repairedTasks],
                ['助手方法', report.added.methods],
                ['暂停的计划', report.added.pausedSchedules],
                ['已有相同记录', report.unchanged],
              ].map(([name, n]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{n}</dd>
                </div>
              ))}
            </dl>
            <p className="muted">
              旧记录可从分叉继续，计划保持暂停，原有连接不会启用。
              {report.withMemory
                ? '同时导入偏好和记忆。旧版 AGENTS.md 仅供在「编辑助手」里查看和摘取。'
                : ''}
            </p>
            {(report.conflicts > 0 ||
              report.attachments.missing > 0 ||
              report.added.partialTasks > 0) && (
              <p className="backup-warning">
                {[
                  report.conflicts > 0 && report.conflicts + ' 项冲突保留现状',
                  report.added.partialTasks > 0 && report.added.partialTasks + ' 项历史不完整',
                  report.attachments.missing > 0 && report.attachments.missing + ' 份附件待关联',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            {!!report.noticeCount && (
              <details className="import-review">
                <summary>查看 {report.noticeCount} 条提示</summary>
                {report.notices.map((note, i) => (
                  <p key={i}>
                    <b>{note.record}</b>　{note.reason}
                  </p>
                ))}
                {report.noticeCount > report.notices.length && (
                  <small>这里显示前 {report.notices.length} 条，CLI 预览可查看完整清单。</small>
                )}
              </details>
            )}
            {!canImport && !done && <p>没有要新增或补齐的记录。</p>}
          </>
        ) : (
          <>
            <div className="fields">
              <label className="field">
                来源名称
                <input
                  disabled={busy}
                  required
                  maxLength={128}
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                />
              </label>
              <label className="field">
                原工作空间
                <input
                  disabled={busy}
                  required
                  maxLength={128}
                  value={space}
                  onChange={(e) => setSpace(e.target.value)}
                />
              </label>
            </div>
            <small className="muted">同一来源更新备份时，保留这两个名称。不同电脑请分别命名。</small>
            <label className="toggle">
              <input
                type="checkbox"
                disabled={busy}
                checked={withMemory}
                onChange={(e) => include(e.target.checked)}
              />
              同时导入助手的个人偏好和记忆
            </label>
            {withMemory && (
              <small className="muted">同时保留旧版工作规则，可在编辑助手时选用需要的段落。</small>
            )}
          </>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          {done ? (
            <>
              <button className="quiet" onClick={close}>
                完成
              </button>
              {report?.firstAgent && (
                <button className="primary" onClick={() => nav(report.firstTask, report.firstAgent)}>
                  {report.firstTask ? '打开工作记录' : '使用导入的助手'}
                  <ArrowRight />
                </button>
              )}
            </>
          ) : (
            <>
              <button
                className="quiet"
                disabled={busy}
                onClick={() => (report ? edit() : modal('settings'))}
              >
                {report ? '重新选择' : '返回'}
              </button>
              <button
                className="primary"
                disabled={busy || !file || !space.trim() || !source.trim() || (!!report && !canImport)}
                onClick={() => void read()}
              >
                {busy ? <Spinner /> : <ArchiveRestore />}
                {report ? (busy ? '正在导入…' : '确认导入') : busy ? '正在核对…' : '预览备份'}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  )
}
