import { tr } from './i18n/files.ts'
import { OfficeEditor } from './OfficeEditor.tsx'
import { type DocumentSource } from './useDocumentSave.ts'
import type { PdfSource } from './PdfDocument.tsx'
import { useEffect, useRef, useState, lazy, Suspense } from 'react'
import { ArrowLeft, X } from 'lucide-react'
import type { Artifact } from '../src/protocol/views.ts'
import { useDesk, type Panel } from './context.ts'
import { client, message } from './state/session.ts'
import { IconButton, Spinner } from './ui.tsx'
import { Files } from './documents/Files.tsx'
import { Document } from './documents/Document.tsx'
const PdfEditor = lazy(() => import('./PdfDocument.tsx').then((m) => ({ default: m.PdfEditor })))
export default function Inspector({ panel }: { panel: Panel }) {
  const { item, tool, mobile, canEdit } = useDesk()
  const [pdfSource, openPdf] = useState<PdfSource>()
  const [officeSource, openOffice] = useState<DocumentSource>()
  const widthRef = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(Number(localStorage.getItem('cw.panel.width')) || 442)
  const [held, hold] = useState(false)
  const [pinned, load] = useState<Artifact>()
  const [problem, warn] = useState('')
  const id = panel.type === 'artifact' ? panel.id : undefined
  const row = id ? item?.artifacts.find((a) => a.id === id) : undefined
  useEffect(() => {
    warn('')
    if (!id || !item || row) return
    const ac = new AbortController()
    void client
      .artifact(item.task.id, id, ac.signal)
      .then((a) => {
        if (!ac.signal.aborted) load(a)
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [id, item?.task.id, item?.cursor, row])
  const artifact =
    row ?? (id && pinned?.id === id && pinned.taskId === item?.task.id ? pinned : undefined)
  const version = panel.type === 'artifact' ? (panel.version ?? artifact?.version) : undefined
  const file =
    panel.type === 'resource'
      ? panel.resource
      : artifact?.editions.find((e) => e.version === version)?.resource
  const resize = (n: number) => {
    const px = Math.max(330, Math.min(n, Math.floor(innerWidth * 0.53)))
    setWidth(px)
    localStorage.setItem('cw.panel.width', String(px))
  }
  return (
    <aside
      aria-label={tr('资料和成果')}
      className="inspector"
      ref={widthRef}
      style={mobile ? {} : { width }}
    >
      {pdfSource && (
        <Suspense fallback={<Spinner />}>
          <PdfEditor source={pdfSource} close={() => openPdf(undefined)} />
        </Suspense>
      )}
      {officeSource && <OfficeEditor source={officeSource} close={() => openOffice(undefined)} />}
      {!mobile && (
        <div
          className="resize"
          tabIndex={0}
          role="separator"
          aria-label={tr('调整资料栏宽度')}
          aria-orientation="vertical"
          aria-valuenow={width}
          aria-valuemin={330}
          aria-valuemax={Math.floor(innerWidth * 0.53)}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            hold(true)
          }}
          onLostPointerCapture={() => hold(false)}
          onPointerMove={(e) => {
            if (held) resize(innerWidth - e.clientX)
          }}
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.preventDefault()
              resize(width + (e.key === 'ArrowLeft' ? 20 : -20))
            }
          }}
        />
      )}
      <header className="bar">
        {panel.type !== 'files' && (
          <IconButton label={tr('返回资料')} onClick={() => tool({ type: 'files' })}>
            <ArrowLeft />
          </IconButton>
        )}
        <strong>
          {panel.type === 'files' ? tr('资料和成果') : artifact ? tr('工作成果') : tr('文件预览')}
        </strong>
        <span className="push" />
        <IconButton label={tr('收起资料栏')} onClick={() => tool(undefined)}>
          <X />
        </IconButton>
      </header>
      {panel.type === 'files' ? (
        <Files key={item?.task.id} />
      ) : problem ? (
        <p className="error">{problem}</p>
      ) : file ? (
        <Document
          openOffice={openOffice}
          openPdf={openPdf}
          file={file}
          artifact={artifact}
          version={version}
          point={panel.type === 'resource' ? panel.point : undefined}
          key={JSON.stringify([
            file.id,
            artifact?.taskId,
            artifact?.id,
            version,
            canEdit,
            item?.task.archived,
            panel.type === 'resource' ? panel.focusId : undefined,
          ])}
        />
      ) : (
        <div className="center">
          <Spinner />
        </div>
      )}
    </aside>
  )
}
