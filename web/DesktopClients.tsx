import { tr } from './i18n/devices.ts'
import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import { type DesktopLaunch, terminalStatus, integrationConfig } from '../src/protocol/desktop.ts'
import { useDesk } from './context.ts'
import { Spinner } from './ui.tsx'

const destinations = { mcp: 'MCP', acp: 'ACP', terminal: '命令行' } as const
type Choice = keyof typeof destinations

export function DesktopClients({ back }: { back: () => void }) {
  const { toast } = useDesk()
  const [install, assign] = useState<DesktopLaunch>()
  const [error, fail] = useState(false)
  const [choice, show] = useState<Choice>('mcp')
  const [name, change] = useState('planner')
  const output = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    let disposed = false
    void window.cogine?.launcher?.().then(
      (data) => {
        if (!disposed) {
          if (data) assign(data)
          else fail(true)
        }
      },
      () => {
        if (!disposed) fail(true)
      },
    )
    return () => {
      disposed = true
    }
  }, [])
  const config =
    install &&
    (choice === 'terminal' ? terminalStatus(install) : integrationConfig(install, choice, name))
  async function copy() {
    if (!config) return
    try {
      await navigator.clipboard.writeText(config)
      toast(choice === 'terminal' ? tr('已复制命令') : tr('已复制启动配置'))
    } catch {
      output.current?.select()
      toast(tr('已选中文字，请按复制快捷键。'))
    }
  }
  return (
    <>
      {error ? (
        <p role="alert" className="error">
          {tr('无法读取安装位置，请重新打开桌面端。')}
        </p>
      ) : !install ? (
        <Spinner />
      ) : (
        <>
          <div className="line" role="group" aria-label={tr('接入方式')}>
            {(Object.keys(destinations) as Choice[])
              .filter((k) => k !== 'terminal' || install.cli)
              .map((k) => (
                <button
                  key={k}
                  className={'pill ' + (choice === k ? 'selected' : '')}
                  aria-pressed={choice === k}
                  onClick={() => show(k)}
                >
                  {tr(destinations[k])}
                </button>
              ))}
          </div>
          {choice !== 'terminal' && (
            <label className="field">
              {tr('应用标识')}
              <input
                value={name}
                spellCheck={false}
                maxLength={64}
                onChange={(e) => change(e.target.value)}
                aria-invalid={!config}
              />
              {config ? (
                <small>{tr('一个应用使用一个固定标识。默认只共享该标识创建的任务及后续对话。')}</small>
              ) : (
                <small className="error">
                  {tr('请输入 1 至 64 个英文字母、数字、下划线或连字符。')}
                </small>
              )}
            </label>
          )}
          <label className="field">
            {choice === 'terminal'
              ? install.shell === 'powershell'
                ? tr('PowerShell 命令')
                : tr('终端命令')
              : tr('启动配置')}
            <textarea
              ref={output}
              className="client-launch"
              value={config ?? ''}
              readOnly
              spellCheck={false}
              rows={choice === 'terminal' ? 4 : 12}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <small className="muted">
            {tr(
              '{0}使用时保持工作台或独立主机运行。移动应用后请重新复制。',
              choice === 'terminal'
                ? tr('在本机查看主机状态。把 status 换成 help 查看全部命令。')
                : choice === 'mcp'
                  ? tr(
                      '合并到支持 mcpServers 的本机客户端。使用其他格式时，请保留命令、参数和环境变量。',
                    )
                  : tr('在编辑器中添加自定义 ACP Agent，按编辑器的格式填写命令、参数和环境变量。'),
            )}
          </small>
        </>
      )}
      <div className="actions">
        <button className="quiet" onClick={back}>
          {tr('返回')}
        </button>
        <div className="push" />
        <button className="primary" onClick={copy} disabled={!config}>
          <Copy />
          {choice === 'terminal' ? tr('复制命令') : tr('复制配置')}
        </button>
      </div>
    </>
  )
}
