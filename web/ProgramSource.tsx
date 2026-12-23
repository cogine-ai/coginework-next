import { tr } from './i18n/files.ts'
import { useState } from 'react'
import { Code2 } from 'lucide-react'
import type { Request } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'

export function ProgramSource({ program }: { program: NonNullable<Request['program']> }) {
  const [path, choose] = useState(program.path)
  const [wrapped, wrap] = useState(true)
  const [content, show] = useState<{ path: string; text: string }>()
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const open = content?.path === path
  async function read() {
    if (open) {
      show(undefined)
      return
    }
    wait(true)
    warn('')
    try {
      const source = await client.programSource(program.id, program.version, path)
      show({ path, text: source.text })
    } catch (e) {
      warn(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="program-source">
      <div className="line wrap">
        {program.files.length > 1 && (
          <select
            aria-label={tr('程序文件')}
            value={path}
            disabled={busy}
            onChange={(e) => {
              choose(e.target.value)
              show(undefined)
              warn('')
            }}
          >
            {program.files.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        )}
        <button className="quiet" onClick={() => void read()} disabled={busy}>
          <Code2 />
          {open ? tr('收起源码') : tr('查看源码')}
        </button>
        {open && (
          <button className="quiet" onClick={() => wrap(!wrapped)}>
            {wrapped ? tr('关闭自动换行') : tr('开启自动换行')}
          </button>
        )}
      </div>
      {open && (
        <pre
          className={'plain' + (wrapped ? ' soft-lines' : '')}
          aria-label={tr('程序源码')}
          tabIndex={0}
        >
          {content.text}
        </pre>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  )
}
