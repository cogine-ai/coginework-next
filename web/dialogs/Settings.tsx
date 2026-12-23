import { modelName, modelProvider } from '../i18n/labels.ts'
import { LanguageSelect } from '../i18n/LanguageSelect.tsx'
import { tr } from '../i18n/workspace.ts'
import { useState } from 'react'
import {
  Smartphone,
  ArchiveRestore,
  Monitor,
  Cpu,
  CheckCircle2,
  ChevronRight,
  Waypoints,
  ChartNoAxesCombined,
} from 'lucide-react'
import { useDesk } from '../context.ts'
import { deviceCode } from '../state/device.ts'
import { message } from '../state/session.ts'
import { Page } from './Page.tsx'

export default function Settings() {
  const { home, owner, modal } = useDesk()
  const [theme, change] = useState(localStorage.getItem('cw.theme') ?? 'auto')
  const [error, warn] = useState('')
  return (
    <Page title={tr('设置')}>
      {window.cogine && (
        <label className="toggle">
          <input
            type="checkbox"
            defaultChecked={localStorage.getItem('cw.notifications') === '1'}
            onChange={(e) => localStorage.setItem('cw.notifications', e.target.checked ? '1' : '0')}
          />
          {tr('在后台时通知我工作结果和待答问题')}
        </label>
      )}
      <LanguageSelect />
      <label className="field">
        {tr('外观')}
        <select
          value={theme}
          onChange={(e) => {
            const value = e.target.value
            localStorage.setItem('cw.theme', value)
            window.dispatchEvent(new Event('cw-theme'))
            change(value)
          }}
        >
          <option value="auto">{tr('跟随系统')}</option>
          <option value="light">{tr('浅色')}</option>
          <option value="dark">{tr('深色')}</option>
        </select>
      </label>
      <div className="directory-row">
        <div className="pick-row">
          <Monitor />
          <span>
            {home.name}
            <small>
              {owner ? tr('本地主机') : home.access === 'view' ? tr('远程查看') : tr('远程控制')}
            </small>
          </span>
        </div>
        {window.cogine && (
          <button
            className="secondary"
            onClick={() => window.cogine!.openWeb().catch((e) => warn(message(e)))}
          >
            {tr('在网页打开')}
          </button>
        )}
      </div>
      {!owner && home.device && (
        <details className="device-identity">
          <summary>{tr('本设备 · {0} · {1}', home.device.label, deviceCode(home.device.id))}</summary>
          <code>{home.device.id}</code>
        </details>
      )}
      {owner && (
        <>
          <button className="pick-row" onClick={() => modal('connect')}>
            <Smartphone />
            <span>
              {tr('连接设备')}
              <small>{home.remote ?? tr('尚未设置远程入口')}</small>
            </span>
            <ChevronRight />
          </button>
          <button className="pick-row" onClick={() => modal('import')}>
            <ArchiveRestore />
            <span>
              {tr('导入旧版工作')}
              <small>{tr('预览 CogineWork 备份中的助手、对话和原件')}</small>
            </span>
            <ChevronRight />
          </button>
          <button className="pick-row" onClick={() => modal('models')}>
            <Cpu />
            <span>
              {tr('模型服务')}
              <small>{tr('连接模型，设置新任务默认值')}</small>
            </span>
            <ChevronRight />
          </button>
          <button className="pick-row" onClick={() => modal('usage')}>
            <ChartNoAxesCombined />
            <span>
              {tr('模型用量')}
              <small>{tr('查看消耗、重试与最近执行')}</small>
            </span>
            <ChevronRight />
          </button>
          <button className="pick-row" onClick={() => modal('extensions')}>
            <Waypoints />
            <span>
              {tr('扩展与工具')}
              <small>{tr('技能、MCP 和内置工具')}</small>
            </span>
            <ChevronRight />
          </button>
        </>
      )}
      <h3>{tr('可用模型')}</h3>
      {home.models.map((m) => (
        <div className="line" key={m.id}>
          <span className="wrap">{modelName(m)}</span>
          {m.vision && <span className="pill">{tr('视觉')}</span>}
          <span className="push" />
          <span className="muted">{modelProvider(m)}</span>
          {m.id === home.preferred && <CheckCircle2 className="ok" aria-label={tr('主机默认')} />}
        </div>
      ))}
      <div className="chips">
        <a className="muted" href="/LICENSE.txt" download="LICENSE.txt">
          Apache-2.0
        </a>
        <a className="muted" href="/NOTICE.txt" download="NOTICE.txt">
          {tr('项目声明')}
        </a>
        <a className="muted" href="/third-party.txt" download="CogineWork-Web-Notices.txt">
          {tr('下载 Web 组件与字体许可说明')}
        </a>
      </div>
      {error && <p className="error">{error}</p>}
    </Page>
  )
}
