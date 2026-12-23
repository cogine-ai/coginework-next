import { useState, useRef, useEffect } from 'react'
import { FolderOpen, FileCheck2, RefreshCw, TriangleAlert } from 'lucide-react'
import type { Artifact, Publication, PublicationCheck } from '../src/protocol/views.ts'
import { projectName } from '../src/protocol/project.ts'
import { publicationRequest, publicationLog, type PublicationRequest } from './state/publication.ts'
import { Dialog, shortTime, Spinner } from './ui.tsx'
import { AddRoot } from './Directories.tsx'
import { useDesk } from './context.ts'
import { client, message } from './state/session.ts'

const result = {
  matching: '与成果内容一致',
  changed: '磁盘文件已变化，原件仍保留',
  unavailable: '文件不存在或无法访问',
}
export function SaveCopy({
  artifact,
  version,
  close,
}: {
  artifact: Artifact
  version: number
  close: () => void
}) {
  const { home, item, session, send } = useDesk()
  const [recalling, confirm] = useState(false)
  const [rootId, select] = useState(item?.task.roots[0] ?? '')
  const filename = projectName(
    artifact,
    artifact.editions.find((e) => e.version === version),
  )
  const [path, change] = useState(filename)
  const [error, warn] = useState('')
  const [records, set] = useState<Publication[]>([])
  const [busy, lock] = useState(false)
  const [checked, display] = useState<PublicationCheck>()
  const log = publicationLog(home, artifact)
  const [pending, remember] = useState(log.current)
  const inFlight = useRef(false)
  const rootName = (id: string) => home.roots.find((r) => r.id === id)?.name ?? '原目录'
  useEffect(() => {
    const ac = new AbortController()
    client.publications(artifact.id, ac.signal).then(
      (rows) => {
        if (!ac.signal.aborted)
          set((old) => [...old, ...rows.filter((r) => !old.some((o) => o.id === r.id))])
      },
      (e) => {
        if (!ac.signal.aborted) warn(message(e))
      },
    )
    return () => ac.abort()
  }, [artifact.id])
  async function recall() {
    if (inFlight.current || !checked?.recall) return
    inFlight.current = true
    lock(true)
    warn('')
    try {
      const { id, taskId } = checked.record
      await send({ kind: 'artifact.recall', taskId, publicationId: id, preview: checked.recall.token })
      const after = await client.publication(id)
      set((old) => [after.record, ...old.filter((r) => r.id !== id)])
      display(after)
    } catch (e) {
      warn(message(e))
    } finally {
      confirm(false)
      lock(false)
      inFlight.current = false
    }
  }
  async function perform(id?: string, withdraw = false) {
    confirm(false)
    if (inFlight.current) return
    inFlight.current = true
    lock(true)
    warn('')
    let uncertain: PublicationRequest | undefined
    try {
      if (!id) {
        const cmd = pending ?? publicationRequest(home, artifact, version, rootId, path)
        if (!pending) id = await log.submit(cmd)
        uncertain = cmd
        if (!id) {
          const result = await client.reconcile(cmd, withdraw)
          if (result.state === 'withdrawn') {
            log.clear(cmd)
            select(cmd.action.rootId)
            change(cmd.action.path)
            remember(undefined)
            warn('主机未收到原请求，已阻止迟到的写入。')
            return
          }
          if (result.state !== 'accepted') {
            remember(cmd)
            warn('主机还没有这次保存的回执。可以稍后再核对，或撤回未接收的请求。')
            return
          }
          id = result.receipt.publicationId
        }
        if (!id) throw Error('缺少保存记录')
        session.refresh()
      }
      const data = await client.publication(id)
      if (uncertain) {
        if (data.record.state === 'writing') {
          remember(uncertain)
          warn('主机已接收，仍在写入。请稍后核对。')
          return
        }
        log.clear(uncertain)
        remember(undefined)
      }
      set((old) => [data.record, ...old.filter((x) => x.id !== id)])
      display(data)
    } catch (e) {
      if (uncertain) remember(uncertain)
      warn(uncertain ? '暂时无法确认写入结果，请恢复连接后核对。' : message(e))
    } finally {
      inFlight.current = false
      lock(false)
    }
  }
  async function reveal(id: string) {
    try {
      if (!(await window.cogine?.reveal(id))) warn('请核对电脑上的文件位置')
    } catch (e) {
      warn(message(e))
    }
  }
  return (
    <Dialog title="保存到工作目录" close={close}>
      <div className="dialog-body">
        <p className="wrap">
          {filename} · 第 {version} 版
        </p>
        {pending ? (
          <>
            <div className="pick-row" role="status">
              <TriangleAlert />
              <span>
                保存结果待核对
                <small className="wrap">
                  第 {pending.action.version} 版 ·{' '}
                  {home.roots.find((r) => r.id === pending.action.rootId)?.path ?? '原目录'} /{' '}
                  {pending.action.path}
                </small>
              </span>
            </div>
            <p className="muted">核对只查看原请求。撤回不会删除已写入的文件。</p>
            <div className="actions">
              <button className="quiet" disabled={busy} onClick={() => void perform(undefined, true)}>
                撤回未接收的请求
              </button>
              <button className="primary" disabled={busy} onClick={() => void perform()}>
                <RefreshCw />
                核对保存结果
              </button>
            </div>
          </>
        ) : checked ? (
          <>
            <div className="pick-row">
              {checked.record.recall?.state === 'stored' || checked.current === 'matching' ? (
                <FileCheck2 className="ok" />
              ) : (
                <TriangleAlert />
              )}
              <span>
                {checked.record.recall?.state === 'stored'
                  ? '已收回到工作台'
                  : checked.current === 'matching'
                    ? checked.record.state === 'saved'
                      ? '已保存并核对'
                      : checked.record.state === 'same'
                        ? '已存在相同副本'
                        : result.matching
                    : result[checked.current]}
                <small className="wrap">
                  第 {checked.record.version} 版 ·{' '}
                  {checked.file ?? rootName(checked.record.rootId) + ' / ' + checked.record.path}
                </small>
              </span>
            </div>
            {checked.record.message && <p className="muted">上次保存记录 · {checked.record.message}</p>}
            {checked.record.recall?.message && <p className="muted">{checked.record.recall.message}</p>}
            {checked.recall &&
              (recalling ? (
                <div>
                  <p className="wrap">
                    将从工作目录移走「{checked.record.path}」，工作台保留第 {checked.record.version}{' '}
                    版。只收回上次保存后没有动过的副本。
                  </p>
                  <div className="actions">
                    <button className="quiet" disabled={busy} onClick={() => confirm(false)}>
                      取消
                    </button>
                    <button className="secondary" disabled={busy} onClick={() => void recall()}>
                      确认收回副本
                    </button>
                  </div>
                </div>
              ) : (
                <button className="quiet" disabled={busy} onClick={() => confirm(true)}>
                  收回此副本
                </button>
              ))}
            <div className="actions">
              <button
                className="quiet"
                disabled={busy}
                onClick={() => {
                  confirm(false)
                  display(undefined)
                  warn('')
                }}
              >
                另存一份
              </button>
              <button className="quiet" disabled={busy} onClick={() => void perform(checked.record.id)}>
                <RefreshCw />
                重新核对
              </button>
              {window.cogine && checked.file && (
                <button className="secondary" onClick={() => void reveal(checked.record.id)}>
                  <FolderOpen />
                  显示文件
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {home.roots.length > 0 && (
              <label className="field">
                目标目录
                <select value={rootId} onChange={(e) => select(e.target.value)} disabled={busy}>
                  <option value="">选择一个工作目录</option>
                  {home.roots.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.path}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <AddRoot disabled={busy} scope={rootId} selected={(r) => select(r.id)} />
            <label className="field">
              文件名
              <input disabled={busy} value={path} onChange={(e) => change(e.target.value)} />
            </label>
            <small className="muted">
              可以填写现有子目录，如「交付/{filename}
              」。已有文件不会被覆盖，保存副本也不会扩大助手的读取范围。
            </small>
            <div className="actions">
              <button className="quiet" onClick={close}>
                取消
              </button>
              <button
                className="primary"
                disabled={busy || !rootId || !path.trim()}
                onClick={() => void perform()}
              >
                保存副本
              </button>
            </div>
          </>
        )}
        {busy && <Spinner />}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {!pending && !!records.length && (
          <section>
            <h3>最近的保存记录</h3>
            {records.map((r) => (
              <button
                key={r.id}
                className="pick-row"
                disabled={busy}
                onClick={() => void perform(r.id)}
              >
                <FolderOpen />
                <span>
                  {rootName(r.rootId)} / {r.path}
                  <small>
                    第 {r.version} 版 · {shortTime(r.created)} ·{' '}
                    {
                      {
                        writing: '保存中',
                        saved: r.recall?.state === 'stored' ? '已收回' : '已保存',
                        same: '相同副本',
                        failed: '未写入',
                        unknown: '待核对',
                      }[r.state]
                    }
                  </small>
                </span>
                <span className="muted">核对</span>
              </button>
            ))}
          </section>
        )}
        {checked && (
          <div className="actions">
            <button className="primary" onClick={close}>
              完成
            </button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
