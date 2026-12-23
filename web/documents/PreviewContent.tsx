import { tr } from '../i18n/files.ts'
import { RichText } from '../Deferred.tsx'
import { useEffect, useRef } from 'react'
import { Maximize2 } from 'lucide-react'
import type { Resource } from '../../src/protocol/views.ts'
import type { Preview } from '../../src/protocol/client.ts'
import { PatchView } from '../GitReview.tsx'
import { LocatedText } from '../MaterialFind.tsx'
import { address, coordinates, type MaterialHit } from '../../src/protocol/material.ts'
import { type OrderCell } from '../OrderEdit.tsx'

export function PreviewContent({
  hit,
  inspect,
  file,
  data,
  anchor,
  adjust,
  report,
  analysis,
}: {
  file: Resource
  data: Preview
  hit?: MaterialHit
  inspect: (cell: string, hit?: MaterialHit) => void
  anchor: (s: string) => void
  adjust?: (cell: OrderCell) => void
  report?: boolean
  analysis?: boolean
}) {
  const active = useRef<HTMLTableCellElement>(null)
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'center', inline: 'center' })
  }, [hit, data])
  const md = /\.md$/i.test(file.name)
  if (data.kind === 'table') {
    const summary = analysis && (data.sheet === '汇总' || data.sheet === 'Summary')
    const cols = summary ? Math.max(1, ...data.rows.map((r) => r.length)) : 1
    const clipped = new Set(data.clipped)
    const excel = !!report
    const long = data.count > 25 && !summary && !excel
    return (
      <div className={summary ? 'sheet summary-sheet' : long ? 'sheet long-sheet' : 'sheet'}>
        <table>
          {long && data.headings?.length ? (
            <thead>
              <tr>
                <th scope="col">1</th>
                {data.headings.map((label, column) => (
                  <th key={column} scope="col" title={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {data.rows.map((row, i) => (
              <tr
                key={i}
                data-current={
                  (hit?.cell && coordinates(hit.cell)?.row === data.offset + i) || undefined
                }
                className={
                  excel
                    ? i + data.offset === 3
                      ? 'head'
                      : (row[0] === '总计' || row[0] === 'Total') && row.length === 6 && !row[2]
                        ? 'total'
                        : ''
                    : summary &&
                        (row[0] === '全部记录' || row[0] === 'All records') &&
                        data.rows[i + 1]?.length === 0
                      ? 'total'
                      : i === 0 && !data.offset
                        ? 'head'
                        : ''
                }
              >
                <th>{i + data.offset + 1}</th>
                {row.map((v, col) => {
                  const cell = address(i + data.offset, col)
                  const current = hit?.cell === cell
                  return (
                    <td
                      key={col}
                      ref={current ? active : undefined}
                      title={v}
                      data-cell={cell}
                      className={
                        (/^-?[\d,.]+$/.test(v) ? 'number' : '') + (current ? ' selected-hit' : '')
                      }
                      colSpan={
                        summary && row.length === 1
                          ? cols
                          : excel && row.length === 1 && i < 2
                            ? Math.max(1, data.rows[3]?.length ?? 1)
                            : 1
                      }
                      onClick={() => anchor(tr('第 {0} 行 · {1}', i + data.offset + 1, v.slice(0, 80)))}
                    >
                      {adjust &&
                      row.length === 6 &&
                      i + data.offset >= 4 &&
                      row[2] &&
                      (col === 3 || col === 4) ? (
                        <button
                          className="money-edit"
                          aria-label={tr(
                            '修改 {0} {1}{2}',
                            row[0],
                            col === 3 ? tr('原金额 D') : tr('退款 E'),
                            i + data.offset + 1,
                          )}
                          onClick={(e) => {
                            e.stopPropagation()
                            adjust({ row, column: col, line: i + data.offset + 1 })
                          }}
                        >
                          {v}
                        </button>
                      ) : clipped.has(cell) || v.length > 24 || v.includes('\n') ? (
                        <button
                          className="cell-more"
                          aria-label={tr('查看完整单元格 {0}', cell)}
                          onClick={(e) => {
                            e.stopPropagation()
                            inspect(cell, current ? hit : undefined)
                          }}
                        >
                          <span className="ellipsis">{v}</span>
                          <Maximize2 />
                        </button>
                      ) : current ? (
                        <LocatedText text={v} hit={hit} offset={0} />
                      ) : (
                        v
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  if (hit)
    return (
      <pre className="document-text">
        <LocatedText text={data.text} offset={data.offset} hit={hit} />
      </pre>
    )
  if (/\.(diff|patch)$/i.test(file.name)) return <PatchView text={data.text} />
  if (md) return <RichText text={data.text} />
  if (/\.html?$/i.test(file.name))
    return (
      <>
        <small>
          {tr('静态预览 · 不运行脚本{0}', data.count > data.text.length ? tr(' · 仅部分内容') : '')}
        </small>
        <iframe
          className="html-view"
          title={tr('静态 HTML 预览')}
          sandbox=""
          srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${data.text}`}
        />
      </>
    )
  return <pre className="document-text">{data.text}</pre>
}
