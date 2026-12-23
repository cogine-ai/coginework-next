import { tr } from './i18n/workspace.ts'
import { language } from './i18n/language.ts'
import { useState } from 'react'
import { Clipboard, Sheet, X } from 'lucide-react'
import type { Paste } from './state/paste.ts'
import { Dialog, IconButton } from './ui.tsx'

export function Pasted({
  item,
  remove,
  insert,
  remaining,
}: {
  item: Paste
  remove: () => void
  insert: () => void
  remaining: number
}) {
  const [open, set] = useState(false)
  const { name, table, text } = item
  const info = table
    ? tr('{0} 行 × {1} 列', table.rows, table.columns)
    : tr('{0} 字符', text.length.toLocaleString(language()))
  return (
    <>
      <span className="chip">
        <button
          className="file-link"
          aria-label={tr('预览 {0}', name)}
          title={name}
          onClick={() => set(true)}
        >
          {table ? <Sheet /> : <Clipboard />}
          <span className="ellipsis">
            {name} · {info}
          </span>
        </button>
        <IconButton label={tr('移除 {0}', name)} onClick={remove}>
          <X />
        </IconButton>
      </span>
      {open && (
        <Dialog title={name} close={() => set(false)} wide={!!table}>
          <div className="dialog-body">
            <p className="muted">{tr('{0} · 暂存在本机，发送时作为附件上传。', info)}</p>
            {table ? (
              <div className="table-wrap paste-preview">
                <table>
                  <tbody>
                    {text
                      .split(/\r?\n/, 16)
                      .map(
                        (row, n) =>
                          n < table.rows && (
                            <tr key={n}>
                              {row
                                .split('\t', 20)
                                .map((cell, i) =>
                                  n ? <td key={i}>{cell}</td> : <th key={i}>{cell}</th>,
                                )}
                            </tr>
                          ),
                      )}
                  </tbody>
                </table>
              </div>
            ) : (
              <pre className="plain paste-preview">{text.slice(0, 16000)}</pre>
            )}
            {(table ? table.rows > 16 || table.columns > 20 : text.length > 16000) && (
              <small className="muted">{tr('仅预览开头部分，发送时保留完整内容。')}</small>
            )}
            <div className="actions">
              <button
                className="secondary"
                disabled={text.length > remaining}
                title={text.length > remaining ? tr('超过输入框的 64,000 字符上限') : undefined}
                onClick={insert}
              >
                {tr('插回输入框')}
              </button>
              <button className="primary" onClick={() => set(false)}>
                {tr('保留附件')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
