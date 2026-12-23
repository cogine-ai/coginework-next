import { tr } from './i18n/extensions.ts'
import { useEffect, useState } from 'react'
import type { Extension } from '../src/protocol/views.ts'
import type { ToolsView } from '../src/protocol/extensions.ts'
import { message, client } from './state/session.ts'
import { Spinner } from './ui.tsx'

type Props = {
  entry: Extension
  busy: boolean
  authorize: (value: string | null) => Promise<void>
}

export function ConnectorDetails({ entry, busy, authorize }: Props) {
  const [tools, list] = useState<ToolsView[]>()
  const [error, warn] = useState('')
  const [generation, refresh] = useState(0)
  const [value, input] = useState('')
  const ready = entry.available && (!entry.temporary || entry.temporary.active)
  useEffect(() => {
    if (!ready) return
    const abort = new AbortController()
    list(undefined)
    warn('')
    client
      .manageExtensions({ kind: 'list', id: entry.id }, abort.signal)
      .then((v) => {
        if (!abort.signal.aborted) list(v.tools ?? [])
      })
      .catch((e) => {
        if (!abort.signal.aborted) warn(message(e))
      })
    return () => abort.abort()
  }, [entry.id, entry.version, ready, generation])

  return (
    <>
      <h3 className="wrap">
        {entry.name} · {entry.transport}
      </h3>
      <p className="muted wrap">{entry.detail}</p>
      {!entry.available ? (
        <p>{tr('连接已停用。')}</p>
      ) : (
        entry.temporary && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const secret = value.trim()
              if (!secret || busy) return
              input('')
              void authorize(secret)
            }}
          >
            <label className="field">
              {entry.temporary.active ? tr('更换临时令牌') : tr('临时访问令牌')}
              <input
                type="password"
                autoComplete="new-password"
                required
                maxLength={16384}
                placeholder={tr('粘贴令牌，不含 Bearer 前缀')}
                value={value}
                onChange={(e) => input(e.target.value)}
              />
            </label>
            <small className="muted wrap">
              {tr('发送至 {0}。令牌只留在主机内存，停用或重启后清除。', entry.temporary.address)}
            </small>
            <div className="actions">
              {entry.temporary.active && (
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={() => {
                    input('')
                    void authorize(null)
                  }}
                >
                  {tr('清除令牌')}
                </button>
              )}
              <span className="push" />
              <button className="secondary" disabled={busy || !value.trim()}>
                {tr('使用令牌')}
              </button>
            </div>
          </form>
        )
      )}
      {ready && (
        <section>
          {error ? (
            <div role="alert">
              <p className="error">{error}</p>
              <button className="secondary" onClick={() => refresh((n) => n + 1)}>
                {tr('重新读取工具')}
              </button>
            </div>
          ) : !tools ? (
            <p className="line" role="status">
              <Spinner />
              {tr('正在读取工具…')}
            </p>
          ) : !tools.length ? (
            <p>{tr('服务没有返回已启用的工具，请核对工具名。')}</p>
          ) : (
            tools.map((t) => (
              <div className="ext-tool" key={t.name}>
                <strong>{t.name}</strong>
                <small className="muted wrap">{t.description}</small>
                <small>{t.readOnly ? tr('只读 · 可直接调用') : tr('每次调用前确认')}</small>
                {t.operation && (
                  <small>
                    {tr(
                      '按 {0} 独立处理{1}',
                      t.operation.keys.join(tr('、')),
                      t.operation.requires ? tr(' · 需等待 {0} 完成', t.operation.requires.tool) : '',
                    )}
                  </small>
                )}
                {t.receipt && (
                  <small className="wrap">
                    {tr(
                      '成功回执 · {0} 为 {1}',
                      t.receipt.field,
                      t.receipt.confirmed.map(String).join(tr(' 或 ')),
                    )}
                  </small>
                )}
                {!!t.checks?.length && <small>{tr('写入核对 · {0}', t.checks.join(tr('、')))}</small>}
              </div>
            ))
          )}
        </section>
      )}
    </>
  )
}
