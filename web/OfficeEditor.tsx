import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Download, Save } from 'lucide-react'
import { RemoteError } from '../src/protocol/client.ts'
import { useDocumentSave, type DocumentSource } from './useDocumentSave.ts'
import { client, message } from './state/session.ts'
import { IconButton, Spinner } from './ui.tsx'
import type { EditorEvent } from './office/bridge.ts'
import './styles/office.css'

export function OfficeEditor({ source, close }: { source: DocumentSource; close: () => void }) {
  const { file, taskId, base, readOnly } = source
  const dialog = useRef<HTMLDialogElement>(null)
  const channel = useRef<MessagePort | undefined>(undefined)
  const [error, warn] = useState('')
  const [ready, opened] = useState(false)
  const [dirty, edited] = useState(false)
  const [busy, wait] = useState(false)
  const [confirm, ask] = useState(false)
  const [conflict, branch] = useState(false)
  const [copy, setCopy] = useState<string>()
  const snapshot = useRef<Uint8Array | undefined>(undefined)
  const commit = useDocumentSave()
  const operation = useRef<'save' | 'copy' | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    const d = dialog.current!
    d.showModal()
    const load = setTimeout(() => {
      if (!channel.current) warn('排版模块没有响应。可返回阅读正文或下载原件。')
    }, 20000)
    return () => {
      clearTimeout(load)
      clearTimeout(timer.current)
      channel.current?.close()
      d.close()
    }
  }, [])
  useEffect(() => {
    if (!dirty) return
    const warnBeforeLeaving = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warnBeforeLeaving)
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving)
  }, [dirty])
  useEffect(
    () => () => {
      if (copy) URL.revokeObjectURL(copy)
    },
    [copy],
  )

  function fail(detail: string) {
    clearTimeout(timer.current)
    warn(detail)
    operation.current = undefined
    wait(false)
  }
  async function persist(bytes: Uint8Array) {
    const mode = operation.current
    if (!mode || readOnly) return
    clearTimeout(timer.current)
    try {
      snapshot.current = bytes
      const result = await client.upload(file.name, bytes)
      await commit({
        kind: 'office.save',
        taskId,
        source: file.id,
        result: result.id,
        base: mode === 'copy' ? undefined : base,
      })
      close()
    } catch (e) {
      setCopy(URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file.mime })))
      if (e instanceof RemoteError && e.code === 'changed_artifact') branch(true)
      fail(message(e))
    }
  }
  function save(asCopy = false) {
    if (readOnly || operation.current || !channel.current) return
    operation.current = asCopy ? 'copy' : 'save'
    ask(false)
    wait(true)
    warn('')
    if (snapshot.current) {
      void persist(snapshot.current)
      return
    }
    channel.current.postMessage('save')
    timer.current = setTimeout(() => fail('编辑器保存超时，请保留此页并重试。'), 30000)
  }
  function leave() {
    if (operation.current) return
    if (dirty) ask(true)
    else close()
  }
  async function open(frame: HTMLIFrameElement) {
    try {
      const bytes = await client.download(file.id)
      if (!frame.isConnected || !frame.contentWindow) return
      const { port1, port2 } = new MessageChannel()
      channel.current?.close()
      channel.current = port1
      port1.onmessage = ({ data }: MessageEvent<EditorEvent>) => {
        switch (data.kind) {
          case 'ready':
            clearTimeout(timer.current)
            opened(true)
            warn('')
            break
          case 'dirty':
            snapshot.current = undefined
            edited(true)
            setCopy(undefined)
            break
          case 'save':
            save()
            break
          case 'result':
            void persist(data.bytes)
            break
          case 'error':
            fail('排版引擎 · ' + data.detail.slice(0, 260))
            break
        }
      }
      timer.current = setTimeout(() => warn('文件排版耗时较长，可以继续等待，或返回查看正文。'), 25000)
      frame.contentWindow.postMessage({ name: file.name, readOnly, bytes }, location.origin, [
        port2,
        bytes.buffer,
      ])
    } catch (e) {
      fail(message(e))
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="office-shell"
      aria-label="Office 排版"
      onCancel={(e) => {
        e.preventDefault()
        leave()
      }}
    >
      <header>
        <IconButton label="返回预览" onClick={leave} disabled={busy}>
          <ArrowLeft />
        </IconButton>
        <strong className="ellipsis">{file.name}</strong>
        {dirty && <span className="office-mark">有修改</span>}
        <span className="push" />
        {readOnly ? (
          <span>只读</span>
        ) : (
          <button className="primary" disabled={!ready || busy} onClick={() => save(conflict)}>
            {busy ? <Spinner /> : <Save />}
            {base && !conflict ? '保存新版' : '另存副本'}
          </button>
        )}
      </header>
      {error && (
        <div role="alert" className="office-warning">
          <span>{error}</span>
          {copy && (
            <a href={copy} download={file.name}>
              <Download />
              下载修改稿
            </a>
          )}
        </div>
      )}
      {confirm && (
        <div className="office-warning" role="alert">
          <span>还有更改未保存。</span>
          <span className="push" />
          <button className="quiet" onClick={() => ask(false)}>
            继续编辑
          </button>
          <button className="quiet danger" onClick={close}>
            放弃修改
          </button>
        </div>
      )}
      <div className="office-body" inert={busy || confirm}>
        {!ready && !error && (
          <div className="office-loading">
            <Spinner />
            正在本机排版…
          </div>
        )}
        <iframe title="Office 文件" src="/office.html" onLoad={(e) => void open(e.currentTarget)} />
      </div>
    </dialog>,
    document.body,
  )
}
