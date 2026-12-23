import { ConnectorDetails } from './ConnectorDetails.tsx'
import { useState, useEffect } from 'react'
import { Blocks, ChevronRight, FileText, Plug, Plus, RefreshCw, Terminal } from 'lucide-react'
import type { ExtensionAction, ExtensionView } from '../src/protocol/extensions.ts'
import { message, client } from './state/session.ts'
import { Dialog, Spinner } from './ui.tsx'
import { useDesk } from './context.ts'
import { AddConnector } from './AddConnector.tsx'

import { DesktopClients } from './DesktopClients.tsx'
import { SkillManifest } from './SkillManifest.tsx'
import { AddSkill } from './AddSkill.tsx'

type Page = 'list' | 'skill' | 'connector' | 'detail' | 'remove' | 'clients'
const title = {
  list: '扩展与工具',
  clients: '从其他应用使用工作台',
  skill: '导入技能',
  connector: '添加 MCP 服务',
  detail: '连接器详情',
  remove: '移除连接器',
}
export function Extensions() {
  const { modal, session, toast, modalTurn } = useDesk()
  const [view, set] = useState<ExtensionView>()
  const [mode, show] = useState<Page>('list')
  const [selected, pick] = useState(modalTurn ?? '')
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  useEffect(() => {
    const ac = new AbortController()
    client.extensions(ac.signal).then(
      (result) => {
        if (ac.signal.aborted) return
        set(result)
        if (modalTurn && result.entries.some((e) => e.source === 'mcp' && e.id === modalTurn))
          show('detail')
      },
      (e) => {
        if (!ac.signal.aborted) warn(message(e))
      },
    )
    return () => ac.abort()
  }, [modalTurn])
  function open(v: Page = 'list') {
    show(v)
    warn('')
  }
  async function change(action: ExtensionAction, text?: string) {
    if (busy) return
    lock(true)
    warn('')
    try {
      const result = await client.manageExtensions(action)
      set(result)
      if (action.kind !== 'credential') open()
      session.refresh()
      if (text) toast(text)
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  const rev = view?.revision ?? ''
  const selectedConfig = view?.entries.find((e) => e.source === 'mcp' && e.id === selected)
  return (
    <Dialog title={title[mode]} close={() => modal()}>
      <div className="dialog-body">
        {mode === 'clients' && <DesktopClients back={() => open()} />}
        {mode === 'skill' && (
          <AddSkill
            busy={busy}
            back={() => open()}
            save={(id, markdown, documents) =>
              change({ kind: 'skill', revision: rev, id, markdown, documents }, '已导入技能')
            }
          />
        )}
        {mode === 'connector' && (
          <AddConnector
            busy={busy}
            back={() => open()}
            save={(config, credential) =>
              change({ kind: 'connector', revision: rev, config, credential }, '已连接 ' + config.id)
            }
          />
        )}
        {mode === 'detail' && selectedConfig && (
          <>
            <ConnectorDetails
              key={selectedConfig.version}
              entry={selectedConfig}
              busy={busy}
              authorize={(credential) =>
                change(
                  { kind: 'credential', id: selected, revision: rev, credential },
                  credential ? '临时令牌已更新' : '临时令牌已清除',
                )
              }
            />
            <div className="actions">
              <button className="quiet danger" onClick={() => open('remove')}>
                移除连接
              </button>
              <span className="push" />
              <button className="secondary" onClick={() => open()}>
                返回
              </button>
            </div>
          </>
        )}
        {mode === 'remove' && (
          <>
            <p>移除服务「{selected}」的本机设置？已产生的结果会保留。</p>
            <div className="actions">
              <button className="quiet" onClick={() => open('detail')}>
                取消
              </button>
              <button
                className="secondary danger"
                disabled={busy}
                onClick={() =>
                  void change({ kind: 'remove', revision: rev, id: selected }, '已移除连接')
                }
              >
                确认移除
              </button>
            </div>
          </>
        )}
        {mode === 'list' && view && (
          <>
            {window.cogine?.launcher && (
              <button className="pick-row" onClick={() => open('clients')}>
                <Terminal />
                <span>
                  从其他应用使用工作台<small>复制本机 MCP、ACP 或命令行配置</small>
                </span>
                <ChevronRight />
              </button>
            )}
            <details className="clip-help">
              <summary>从 Chrome 摘录网页和表格</summary>
              <p>
                解压后打开 <code>chrome://extensions</code>
                ，启用开发者模式，选择「加载已解压的扩展程序」。
              </p>
              <p>
                在目标网页点击扩展，选择要使用的内容。此工作台的本机端口是{' '}
                <strong>{location.port || 80}</strong>。
              </p>
              <a href="/coginework-browser.zip" className="secondary" download>
                下载浏览器扩展
              </a>
            </details>
            {(['skill', 'mcp', 'plugin', 'builtin'] as const).map((source) => {
              const entries = view.entries.filter((e) => e.source === source)
              if (!entries.length && (source === 'builtin' || source === 'plugin')) return null
              const Icon = source === 'skill' ? FileText : source === 'mcp' ? Plug : Blocks
              return (
                <section key={source}>
                  <h3>
                    {{ skill: '技能', mcp: 'MCP 服务', plugin: '原生工具', builtin: '配置' }[source]}
                  </h3>
                  {entries.map((entry) => {
                    const label = (
                      <>
                        <Icon />
                        <span>
                          {entry.name}
                          <small className="wrap">
                            {entry.detail || entry.id}
                            {entry.documentCount ? ' · ' + entry.documentCount + ' 份参考资料' : ''}
                          </small>
                          <SkillManifest value={entry.dependencies} />
                          {entry.temporary && entry.available && (
                            <small>{entry.temporary.active ? '临时令牌已启用' : '需要临时令牌'}</small>
                          )}
                        </span>
                      </>
                    )
                    return (
                      <div key={entry.id} className="directory-row">
                        {source === 'mcp' ? (
                          <button
                            className="pick-row"
                            disabled={busy}
                            onClick={() => {
                              pick(entry.id)
                              open('detail')
                            }}
                          >
                            {label}
                            <ChevronRight />
                          </button>
                        ) : (
                          <div className="pick-row">{label}</div>
                        )}
                        {entry.version && (source === 'skill' || source === 'mcp') && (
                          <button
                            className="quiet"
                            aria-label={(entry.available ? '停用' : '启用') + entry.name}
                            disabled={busy}
                            onClick={() =>
                              void change({
                                kind: 'toggle',
                                source,
                                revision: rev,
                                id: entry.id,
                                enabled: !entry.available,
                              })
                            }
                          >
                            {entry.available ? '停用' : '启用'}
                          </button>
                        )}
                      </div>
                    )
                  })}
                  {source === 'skill' && (
                    <button className="pick-row" onClick={() => open('skill')}>
                      <Plus />
                      <span>
                        导入技能<small>让助手按已有的 SKILL.md 工作</small>
                      </span>
                    </button>
                  )}
                  {source === 'mcp' && (
                    <button className="pick-row" onClick={() => open('connector')}>
                      <Plus />
                      <span>
                        添加 MCP 服务<small>连接本机程序或 HTTP 服务，选择可用工具</small>
                      </span>
                    </button>
                  )}
                </section>
              )
            })}
            <small className="muted">
              在主机编辑 skills 目录或 extensions.json 后，点击重新加载即可更新。
            </small>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {mode === 'list' && (
          <div className="actions">
            <button
              className="quiet"
              disabled={busy}
              onClick={() => void change({ kind: 'reload' }, '扩展已重新加载')}
            >
              <RefreshCw />
              重新加载
            </button>
            <span className="push" />
            {(busy || (!view && !error)) && <Spinner />}
            <button className="primary" onClick={() => modal()}>
              完成
            </button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
