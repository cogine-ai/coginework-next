import { tr } from '../i18n/files.ts'
import { isPage, maxPageBytes } from '../../src/protocol/page.ts'
import { useCallback, useEffect, useState } from 'react'
import { Search, ArrowLeft, ArrowRight } from 'lucide-react'
import type { Artifact, Resource } from '../../src/protocol/views.ts'
import type { Preview } from '../../src/protocol/client.ts'
import { cutSchema, type Cut } from '../../src/protocol/cut.ts'
import { canvasSchema, type Canvas } from '../../src/protocol/design.ts'
import { client, message } from '../state/session.ts'
import { IconButton } from '../ui.tsx'
import { MaterialFind, CellReader } from '../MaterialFind.tsx'
import {
  coordinates,
  textPageChars,
  tablePageRows,
  type MaterialHit,
  type ReadPoint,
} from '../../src/protocol/material.ts'

function offsetFor(point: Pick<ReadPoint, 'cell' | 'page' | 'offset'>, length: number) {
  if (point.page) return 0
  if (point.cell) {
    const row = coordinates(point.cell)?.row ?? 0
    return Math.floor(row / tablePageRows) * tablePageRows
  }
  const start = Math.floor(point.offset / textPageChars) * textPageChars
  return point.offset + length > start + textPageChars ? Math.max(0, point.offset - 4096) : start
}
export function useMaterial(
  file: Resource,
  kind: Artifact['kind'] | undefined,
  point: ReadPoint | undefined,
  reading: boolean,
  setError: (value: string) => void,
  setAnchor: (value: string) => void,
) {
  const [preview, setPreview] = useState<Preview>()
  const [sheet, selectSheet] = useState<string | undefined>(point?.sheet)
  const [tabs, setTabs] = useState<string[]>([])
  const [offset, page] = useState(() => (point ? offsetFor(point, point.query?.length ?? 0) : 0))
  const [jump, seed] = useState(point)
  const [finding, find] = useState(!!point?.query)
  const [hit, highlight] = useState<MaterialHit>()
  const [reader, showCell] = useState<{ cell: string; hit?: MaterialHit; start?: number } | undefined>(
    point?.cell && !point.query ? { cell: point.cell, start: point.offset } : undefined,
  )
  const closeFind = useCallback(() => {
    find(false)
    seed(undefined)
    highlight(undefined)
  }, [])
  const inspect = (cell: string, hit?: MaterialHit) => showCell({ cell, hit })
  const focus = useCallback((value?: MaterialHit) => {
    highlight(value)
    if (!value || value.page) return
    page(offsetFor(value, value.match.length))
  }, [])
  const [cut, setCut] = useState<Cut>()
  const wholePage = !!kind && isPage(file.name) && file.size <= maxPageBytes
  const video = file.mime.startsWith('video/')
  const pdf = file.mime === 'application/pdf'
  const [canvas, setCanvas] = useState<Canvas>()
  const img = file.mime.startsWith('image/')
  const [ocrRequested, readImage] = useState(!!point?.query)
  useEffect(() => {
    if ((img && !ocrRequested) || video || pdf) return
    setError('')
    setPreview(undefined)
    const ac = new AbortController()
    const request = wholePage
      ? client.download(file.id, ac.signal).then((bytes): Preview => {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          return { kind: 'text', offset: 0, text, count: text.length }
        })
      : client.preview(file.id, offset, ac.signal, sheet)
    void request
      .then((p) => {
        if (ac.signal.aborted) return
        if (p.kind === 'text' && kind === 'cut') setCut(cutSchema.parse(JSON.parse(p.text)))
        if (p.kind === 'text' && kind === 'design') setCanvas(canvasSchema.parse(JSON.parse(p.text)))
        if (p.kind === 'table' && p.sheets) setTabs(p.sheets)
        setPreview(p)
      })
      .catch((e) => {
        if (!ac.signal.aborted) {
          setError(message(e))
          if (img) readImage(false)
        }
      })
    return () => ac.abort()
  }, [file.id, wholePage, wholePage ? 0 : offset, img, video, pdf, sheet, kind, ocrRequested])
  const table = /\.(csv|xlsx|tsv)$/i.test(file.name)
  const block = table ? tablePageRows : textPageChars
  const canFind =
    reading &&
    !video &&
    (!img || !!preview || ocrRequested) &&
    !['design', 'cut'].includes(kind ?? '') &&
    (pdf || !!preview || finding)
  useEffect(() => {
    if (!canFind) {
      closeFind()
      return
    }
    function shortcut(e: KeyboardEvent) {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if (finding && e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeFind()
        return
      }
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'f' || e.altKey || e.shiftKey) return
      if (
        e.target instanceof Element &&
        e.target.closest('input,textarea,select,[contenteditable=true]') &&
        !e.target.closest('.material-find')
      )
        return
      e.preventDefault()
      find(true)
      document.querySelector<HTMLInputElement>('.material-find input')?.select()
    }
    document.addEventListener('keydown', shortcut, true)
    return () => document.removeEventListener('keydown', shortcut, true)
  }, [canFind, finding, closeFind])

  return {
    pdf,
    video,
    img,
    preview,
    offset,
    cut,
    canvas,
    hit,
    inspect,
    tabs,
    ocrRequested,
    readImage,
    search: (
      <>
        {' '}
        {canFind && (
          <IconButton
            label={tr('在原件中查找')}
            aria-expanded={finding}
            className={finding ? 'selected' : ''}
            onClick={() => (finding ? closeFind() : find(true))}
          >
            <Search />
          </IconButton>
        )}
      </>
    ),
    controls: (
      <>
        {' '}
        {tabs.length > 1 && (
          <label className="sheet-picker">
            {tr('工作表')}
            <select
              aria-label={tr('选择工作表')}
              value={sheet ?? tabs[0]}
              onChange={(event) => {
                seed(undefined)
                highlight(undefined)
                selectSheet(event.target.value)
                page(0)
                setAnchor('')
              }}
            >
              {tabs.map((tab) => (
                <option key={tab}>{tab}</option>
              ))}
            </select>
          </label>
        )}
        {canFind && finding && (
          <MaterialFind
            initial={jump}
            id={file.id}
            key={sheet ?? ''}
            sheet={sheet}
            table={table}
            focus={focus}
            inspect={inspect}
            close={closeFind}
          />
        )}
        {reader && (
          <CellReader
            id={file.id}
            sheet={sheet}
            cell={reader.cell}
            start={reader.start}
            hit={reader.hit}
            close={() => showCell(undefined)}
          />
        )}
      </>
    ),
    paging: (
      <>
        {' '}
        {preview && !wholePage && preview.count > block && (
          <div className="actions">
            <button
              disabled={offset === 0}
              className="quiet"
              onClick={() => {
                closeFind()
                page(Math.max(0, offset - block))
              }}
            >
              <ArrowLeft />
              {tr('上一页')}
            </button>
            <small>
              {offset + 1} – {Math.min(preview.count, offset + block)} / {preview.count}
            </small>
            <button
              className="quiet"
              disabled={offset + block >= preview.count}
              onClick={() => {
                closeFind()
                page(offset + block)
              }}
            >
              {tr('下一页')}
              <ArrowRight />
            </button>
          </div>
        )}
      </>
    ),
  }
}
