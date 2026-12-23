import { tr } from './i18n/files.ts'
import { useEffect, useRef, useState } from 'react'
import { ChevronUp, ChevronDown, Search, X } from 'lucide-react'
import {
  cellPageChars,
  coordinates,
  type ReadPoint,
  matchesPerPage,
  querySize,
  type CellPage,
  type MatchPage,
  type MaterialHit,
} from '../src/protocol/material.ts'
import { client, message } from './state/session.ts'
import { Dialog, IconButton, Spinner } from './ui.tsx'
import './styles/find.css'

export function LocatedText({
  text,
  offset,
  hit,
}: {
  text: string
  offset: number
  hit?: MaterialHit
}) {
  const mark = useRef<HTMLElement>(null)
  const start = hit ? hit.offset - offset : -1
  const end = start + (hit?.match.length ?? 0)
  useEffect(() => {
    mark.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [text, offset, hit])
  if (!hit || start < 0 || end > text.length || text.slice(start, end) !== hit.match) return text
  return (
    <>
      {text.slice(0, start)}
      <mark ref={mark}>{hit.match}</mark>
      {text.slice(end)}
    </>
  )
}

export function MaterialFind({
  initial,
  id,
  sheet,
  table,
  focus,
  inspect,
  close,
}: {
  id: string
  sheet?: string
  initial?: ReadPoint
  table: boolean
  focus: (hit?: MaterialHit) => void
  inspect: (cell: string, hit?: MaterialHit) => void
  close: () => void
}) {
  const [query, edit] = useState(initial?.query ?? '')
  const [composing, compose] = useState(false)
  const [index, move] = useState(initial?.ordinal ?? 0)
  const [page, store] = useState<{ query: string; result: MatchPage }>()
  const [error, warn] = useState('')
  const offset = Math.floor(index / matchesPerPage) * matchesPerPage
  const result = page?.query === query && page.result.offset === offset ? page.result : undefined
  const hit = result?.hits[index - offset]
  const count = result?.count ?? 0
  const direct = table && coordinates(query.trim()) ? query.trim().toUpperCase() : undefined
  useEffect(() => {
    warn('')
    if (!query.trim() || composing) return
    const ac = new AbortController()
    const timer = setTimeout(
      () => {
        void client
          .findInFile(id, query, offset, ac.signal, sheet)
          .then((result) => {
            if (!ac.signal.aborted) store({ query, result })
          })
          .catch((e) => {
            if (!ac.signal.aborted) warn(message(e))
          })
      },
      offset === 0 && query !== initial?.query ? 180 : 0,
    )
    return () => {
      clearTimeout(timer)
      ac.abort()
    }
  }, [id, sheet, query, offset, composing, initial?.query])
  useEffect(() => focus(hit), [focus, hit])
  function step(by: number) {
    if (count > 1) move((index + by + count) % count)
  }
  return (
    <section className="material-find" aria-label={tr('原件查找')}>
      <div className="find-controls">
        <label>
          <Search />
          <input
            type="text"
            autoFocus={!initial}
            aria-label={tr('查找原文')}
            maxLength={querySize}
            placeholder={table ? tr('关键词或单元格') : tr('查找原文')}
            spellCheck={false}
            value={query}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            onChange={(e) => {
              edit(e.target.value)
              move(0)
              store(undefined)
              warn('')
            }}
            onCompositionStart={() => compose(true)}
            onCompositionEnd={() => compose(false)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || composing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              }
            }}
          />
          <span role="status">
            {result ? (
              count ? (
                index + 1 + ' / ' + count + (result.capped ? '+' : '')
              ) : (
                tr('无匹配')
              )
            ) : query.trim() && !composing && !error ? (
              <Spinner />
            ) : null}
          </span>
        </label>
        <IconButton label={tr('上一处匹配')} onClick={() => step(-1)} disabled={count < 2}>
          <ChevronUp />
        </IconButton>
        <IconButton label={tr('下一处匹配')} onClick={() => step(1)} disabled={count < 2}>
          <ChevronDown />
        </IconButton>
        <IconButton label={tr('关闭查找')} onClick={close}>
          <X />
        </IconButton>
      </div>
      {error && <div role="alert">{error}</div>}
      {hit && (hit.cell || hit.page) && (
        <div className="hit-context">
          {hit.cell ? (
            <button onClick={() => inspect(hit.cell!, hit)} title={tr('查看完整单元格')}>
              {hit.cell}
            </button>
          ) : (
            <span>{tr('第 {0} 页', hit.page)}</span>
          )}
          <span className="hit-before" dir="rtl">
            <bdi>{hit.before}</bdi>
          </span>
          <mark>{hit.match}</mark>
          <span className="ellipsis">{hit.after}</span>
        </div>
      )}
      {direct && direct !== hit?.cell && (
        <button className="open-address" onClick={() => inspect(direct)}>
          {tr('打开单元格 {0}', direct)}
        </button>
      )}
      {result?.notice && <small>{result.notice}</small>}
      {!query && (
        <small>{tr('{0}，区分大小写', table ? tr('在当前工作表内查找') : tr('查找提取的文字'))}</small>
      )}
    </section>
  )
}

export function CellReader({
  start,
  id,
  cell,
  sheet,
  hit,
  close,
}: {
  id: string
  start?: number
  cell: string
  sheet?: string
  hit?: MaterialHit
  close: () => void
}) {
  const [pos, go] = useState(start ?? Math.max(0, (hit?.offset ?? 0) - 900))
  const [page, setPage] = useState<CellPage>()
  const [error, warn] = useState('')
  useEffect(() => {
    setPage(undefined)
    warn('')
    const ac = new AbortController()
    void client
      .readCell(id, cell, pos, ac.signal, sheet)
      .then((value) => {
        if (!ac.signal.aborted) setPage(value)
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [id, cell, sheet, pos])
  return (
    <Dialog title={tr('单元格 {0}', cell)} close={close}>
      {error ? (
        <div className="error" role="alert">
          {error}
        </div>
      ) : !page ? (
        <Spinner />
      ) : (
        <>
          <div className="cell-info">
            {page.sheet && <strong>{page.sheet}</strong>}
            <span>
              {page.count
                ? tr(
                    '{0} – {1} / {2} 字符',
                    page.offset + 1,
                    page.offset + page.text.length,
                    page.count,
                  )
                : tr('空白单元格')}
            </span>
          </div>
          {page.text && (
            <pre className="cell-content" key={pos}>
              <LocatedText text={page.text} offset={page.offset} hit={hit} />
            </pre>
          )}
          {(page.offset > 0 || page.text.length < page.count) && (
            <div className="actions">
              <button
                className="quiet"
                disabled={!page.offset}
                onClick={() => go(Math.max(0, page.offset - cellPageChars))}
              >
                {tr('上一段')}
              </button>
              <button
                className="quiet"
                disabled={page.offset + page.text.length >= page.count}
                onClick={() => go(page.offset + page.text.length)}
              >
                {tr('下一段')}
              </button>
            </div>
          )}
        </>
      )}
    </Dialog>
  )
}
