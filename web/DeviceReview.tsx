import { tr } from './i18n/devices.ts'
import { language } from './i18n/language.ts'
import { useEffect, useRef, useState } from 'react'
import type { Device, ConnectView } from '../src/protocol/connect.ts'
import { Dialog, Spinner } from './ui.tsx'
import { useDesk } from './context.ts'
import { availableOperations, sameOperation, sameGrants } from '../src/protocol/decisions.ts'
import { client } from './state/session.ts'

export type Review = { device: Device; kind: 'rename' | 'revoke' | 'approvals' }
type State = 'ready' | 'writing' | 'checking' | 'unknown' | 'changed'

// Freeze what the owner saw, including the name. Never turn a read-only
// recheck into another write, even on key repeat or a slow pointer release.
export function DeviceReview({
  review: { device, kind },
  finish,
}: {
  review: Review
  finish: (view?: ConnectView, message?: string) => void
}) {
  const rename = kind === 'rename'
  const permissions = kind === 'approvals'
  const { home } = useDesk()
  const [choices] = useState(() => availableOperations(home.extensions))
  const [grants, choose] = useState(() =>
    choices.filter((x) => device.approvals?.some((g) => sameOperation(x, g))),
  )
  const changed = !sameGrants(grants, device.approvals ?? [])
  const [label, edit] = useState(device.label)
  const [state, set] = useState<State>('ready')
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const name = label.trim()
  const busy = state === 'writing' || state === 'checking'
  const close = () => finish()
  const accept = (view: ConnectView) => {
    if (!mounted.current) return
    const now = view.devices.find((d) => d.id === device.id)
    if (permissions) {
      if (
        now?.state === 'active' &&
        now.label === device.label &&
        sameGrants(now.approvals ?? [], grants)
      )
        finish(view, tr('确认权限已更新'))
      else set('changed')
      return
    }
    if (rename ? now?.state === 'active' && now.label === name : !now) {
      finish(view, rename ? tr('设备名称已更新') : tr('此设备已无访问权限'))
    } else set('changed')
  }
  async function check() {
    set('checking')
    try {
      accept(await client.connections())
    } catch {
      if (mounted.current) set('unknown')
    }
  }
  async function apply() {
    if (state !== 'ready') return
    set('writing')
    const target = { deviceId: device.id, expected: { state: 'active' as const, label: device.label } }
    try {
      const view = await client.manage(
        permissions
          ? { kind: 'approvals', ...target, revision: device.approvalRevision ?? 0, scopes: grants }
          : rename
            ? { kind: 'rename', ...target, label: name }
            : { kind: 'revoke', ...target },
      )
      if ('devices' in view) return accept(view)
    } catch {
      // Even an HTTP error from an intermediary may follow a committed change.
    }
    if (mounted.current) await check()
  }
  return (
    <Dialog
      title={permissions ? tr('可确认的操作') : rename ? tr('修改设备名称') : tr('撤销设备访问')}
      close={close}
    >
      <div className="dialog-body">
        <div className="device-identity">
          <strong>{device.label}</strong>
          <small>
            {tr(
              '{0} · {1} 申请',
              device.access === 'control' ? tr('可控制') : tr('仅查看'),
              new Date(device.created).toLocaleString(language()),
            )}
          </small>
          <code>{device.id}</code>
        </div>
        {permissions ? (
          <>
            <p className="muted">
              {tr('勾选后，这台设备可以逐次允许或拒绝对应的请求。每次仍需查看参数并确认。')}
            </p>
            {!choices.length && <p>{tr('当前没有已启用的连接器写入操作。')}</p>}
            {device.approvals?.some((g) => !choices.some((x) => sameOperation(x, g))) && (
              <p role="status">{tr('部分连接器已变更，旧权限不再匹配。保存时会移除这些权限。')}</p>
            )}
            {choices.map((x) => {
              const selected = grants.some((g) => sameOperation(g, x))
              return (
                <label className="pick-row" key={x.server + '/' + x.tool}>
                  <input
                    type="checkbox"
                    checked={selected}
                    disabled={state !== 'ready' || (!selected && grants.length >= 64)}
                    onChange={() =>
                      choose(selected ? grants.filter((g) => !sameOperation(g, x)) : [...grants, x])
                    }
                  />
                  <span>
                    {x.server} / {x.tool}
                    <small>
                      {home.extensions.find((e) => e.source === 'mcp' && e.id === x.server)?.detail}
                    </small>
                  </span>
                </label>
              )
            })}
            <small>{tr('未勾选的操作、修改原件和本机工具仍在主机确认。')}</small>
          </>
        ) : rename ? (
          <label className="field">
            {tr('新设备名称')}
            <input
              maxLength={80}
              value={label}
              disabled={state !== 'ready'}
              onChange={(e) => edit(e.target.value)}
            />
          </label>
        ) : (
          <p className="muted">{tr('这台设备需要重新配对才能访问。主机上的工作会继续运行。')}</p>
        )}
        {state === 'unknown' && (
          <p className="error" role="alert">
            {tr('未收到回执，暂时无法核对设备。请恢复连接后重新核对。')}
          </p>
        )}
        {state === 'changed' && (
          <p className="error" role="alert">
            {tr('当前设备信息与预期不符，请返回列表重新核对。')}
          </p>
        )}
        <div className="actions">
          <button className="secondary" onClick={close}>
            {state === 'ready' ? tr('取消') : tr('返回设备列表')}
          </button>
          {state === 'ready' && (
            <button
              key="apply"
              className={rename || permissions ? 'primary' : 'secondary danger'}
              disabled={permissions ? !changed : rename && (!name || name === device.label)}
              onKeyDown={(event) => {
                if (event.repeat) event.preventDefault()
              }}
              onClick={() => void apply()}
            >
              {permissions ? tr('保存权限') : rename ? tr('保存名称') : tr('确认撤销')}
            </button>
          )}
          {busy && (
            <span className="doing" role="status">
              <Spinner />
              {state === 'checking' ? tr('正在核对设备…') : tr('正在提交…')}
            </span>
          )}
          {state === 'unknown' && (
            <button key="check" className="secondary" onClick={() => void check()}>
              {tr('重新核对')}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
