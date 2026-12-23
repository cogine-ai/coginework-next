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
    ? table.rows + ' 行 × ' + table.columns + ' 列'
    : text.length.toLocaleString('zh-CN') + ' 字符'
  return (
    <>
      <span className="chip">
        <button
          className="file-link"
          aria-label={'预览 ' + name}
          title={name}
          onClick={() => set(true)}
        >
          {table ? <Sheet /> : <Clipboard />}
          <span className="ellipsis">
            {name} · {info}
          </span>
        </button>
        <IconButton label={'移除 ' + name} onClick={remove}>
          <X />
        </IconButton>
      </span>
      {open && (
        <Dialog title={name} close={() => set(false)} wide={!!table}>
          <div className="dialog-body">
            <p className="muted">{info} · 暂存在本机，发送时作为附件上传。</p>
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
              <small className="muted">仅预览开头部分，发送时保留完整内容。</small>
            )}
            <div className="actions">
              <button
                className="secondary"
                disabled={text.length > remaining}
                title={text.length > remaining ? '超过输入框的 64,000 字符上限' : undefined}
                onClick={insert}
              >
                插回输入框
              </button>
              <button className="primary" onClick={() => set(false)}>
                保留附件
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}
