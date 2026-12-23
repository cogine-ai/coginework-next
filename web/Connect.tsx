import { tr } from './i18n/devices.ts'
import { language } from './i18n/language.ts'
import { useState, useEffect, useRef } from 'react'
import { Check, Copy, Smartphone, Monitor, Pause, Play, QrCode } from 'lucide-react'
import type { ConnectView, Invitation } from '../src/protocol/connect.ts'
import { DeviceReview, type Review } from './DeviceReview.tsx'
import { deviceCode } from './state/device.ts'
import { Dialog, Spinner } from './ui.tsx'
import { useDesk } from './context.ts'
import { message, client } from './state/session.ts'

function makeQR(url: string) {
  return import('qrcode').then((q) =>
    q.toDataURL(url, { width: 456, margin: 4, errorCorrectionLevel: 'M' }),
  )
}
function ContinueTask({ url }: { url: string }) {
  const [opened, open] = useState(false)
  const [image, set] = useState('')
  const [error, warn] = useState('')
  useEffect(() => {
    if (!opened) return
    let live = true
    set('')
    makeQR(url)
      .then((src) => {
        if (live) set(src)
      })
      .catch((e) => {
        if (live) warn(message(e))
      })
    return () => {
      live = false
    }
  }, [opened, url])
  return (
    <>
      <button className="secondary" aria-expanded={opened} onClick={() => open(!opened)}>
        <QrCode />
        {opened ? tr('收起任务码') : tr('已配对设备打开当前任务')}
      </button>
      {opened && (
        <section className="qr">
          {error ? (
            <p role="alert">{error}</p>
          ) : image ? (
            <img width="184" height="184" src={image} alt={tr('任务二维码')} />
          ) : (
            <Spinner />
          )}
          <small>{tr('请用已配对的浏览器打开。这个码只包含任务地址，不授予访问权限。')}</small>
        </section>
      )}
    </>
  )
}

function CheckAddress({ address, relay }: { address: string; relay?: boolean }) {
  const [busy, wait] = useState(false)
  const [result, report] = useState('')
  const [error, warn] = useState('')
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => active.current?.abort(), [])
  async function run() {
    const abort = (active.current = new AbortController())
    wait(true)
    report('')
    warn('')
    try {
      const response = await client.checkConnect(abort.signal)
      if (response.address !== address) return
      if (response.ok) report(tr('主机已通过此地址连回本机。手机网络可能不同。'))
      else
        warn(
          relay
            ? tr('未能连回主机。请检查站点证书和两端转发进程。')
            : tr('未能连回主机。请核对站点地址、网络和转发设置。'),
        )
    } catch (e) {
      if (!abort.signal.aborted) warn(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="connect-check">
      <button className="quiet" disabled={busy} onClick={() => void run()}>
        {busy ? (
          <>
            <Spinner />
            {tr('正在检查')}
          </>
        ) : (
          tr('检查入口')
        )}
      </button>
      <span role="status" className={error ? 'error' : 'muted'}>
        {error ||
          result ||
          (relay ? tr('自建转发 · 配对仍由本机确认') : tr('从主机测试此地址能否连回这里'))}
      </span>
    </div>
  )
}

export function Connect() {
  const { session, item, modal, toast, home } = useDesk()
  const revision = home.devicesRevision
  const [review, inspect] = useState<Review>()
  const [keepTask, openCurrent] = useState(true)
  const [network, selectNetwork] = useState('')
  const [view, show] = useState<ConnectView>()
  const [invite, display] = useState<Invitation>()
  const [qr, draw] = useState(''),
    [error, warn] = useState('')
  const [busy, working] = useState(false),
    [copied, done] = useState(false)
  const [access, setAccess] = useState<'view' | 'control'>('control')
  useEffect(() => {
    // Pause reads during a write or review. A late poll may never replace
    // a newer confirmation or silently change the device being reviewed.
    if (busy || review) return
    const control = new AbortController()
    const { signal } = control
    let timer: number | undefined
    const refresh = async () => {
      let delay = 1800
      try {
        const v = await client.connections(AbortSignal.any([signal, AbortSignal.timeout(10000)]))
        if (signal.aborted) return
        show(v)
        const now = Date.now()
        if (v.paused || (invite && invite.expires <= now)) display(undefined)
        // Pairing mutations arrive with the regular workspace stream. Idle reads
        // cover changing network interfaces, missed events and ticket expiry.
        if (revision !== undefined) {
          delay = v.networks?.length && !v.address ? 5000 : 30000
          for (const d of v.devices) delay = Math.min(delay, d.expires - now)
          if (invite) delay = Math.min(delay, invite.expires - now)
        }
      } catch (e) {
        if (!signal.aborted) warn(message(e))
      } finally {
        if (!signal.aborted) timer = window.setTimeout(refresh, Math.max(250, delay))
      }
    }
    void refresh()
    return () => {
      control.abort()
      clearTimeout(timer)
    }
  }, [invite, busy, review, revision])
  useEffect(() => {
    let live = true
    draw('')
    done(false)
    if (invite)
      void makeQR(invite.url)
        .then((url) => {
          if (live) draw(url)
        })
        .catch((e) => warn(message(e)))
    return () => {
      live = false
    }
  }, [invite])
  async function manage(a: Parameters<typeof client.manage>[0]) {
    if (busy) return
    warn('')
    working(true)
    try {
      const result = await client.manage(a)
      if ('url' in result)
        display({
          ...result,
          url: result.url + (item && keepTask ? '&task=' + encodeURIComponent(item.task.id) : ''),
        })
      else {
        show(result)
        display(undefined)
      }
    } catch (e) {
      warn(message(e))
    } finally {
      working(false)
    }
  }
  async function lan(ip: string | null) {
    if (busy) return
    working(true)
    warn('')
    try {
      show(await client.lan(ip))
      display(undefined)
      session.refresh()
    } catch (e) {
      warn(message(e))
    } finally {
      working(false)
    }
  }
  if (review)
    return (
      <DeviceReview
        review={review}
        finish={(next, notice) => {
          show(next)
          warn('')
          inspect(undefined)
          if (notice) toast(notice)
        }}
      />
    )
  const active = view?.devices.filter((d) => d.state === 'active') ?? []
  const codes = new Set<string>(),
    duplicates = new Set<string>()
  for (const d of active) {
    const code = deviceCode(d.id)
    if (codes.has(code)) duplicates.add(code)
    codes.add(code)
  }
  const activeIP =
    view?.networks?.find((n) => n.address === network)?.address ?? view?.networks?.[0]?.address
  const pending = view?.devices.filter((d) => d.state === 'pending') ?? []
  return (
    <Dialog title={tr('连接设备')} close={() => modal()}>
      <div className="dialog-body">
        {!view ? (
          !error && <Spinner />
        ) : !view.address ? (
          <>
            <h3>{tr('在同一网络接续工作')}</h3>
            <p className="muted">{tr('让手机或另一台电脑连接到这台主机。扫码后需要在主机上确认。')}</p>
            {activeIP ? (
              <>
                <label className="field">
                  {tr('本机网络')}
                  <select value={activeIP} onChange={(e) => selectNetwork(e.target.value)}>
                    {view.networks?.map((n) => (
                      <option value={n.address} key={n.address}>
                        {n.name} · {n.address}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="muted">
                  {tr(
                    '局域网直连使用明文 HTTP，请仅在可信网络开启。退出主机后入口会关闭，已配对设备的授权会保留。',
                  )}
                </p>
                <button className="primary" disabled={busy} onClick={() => lan(activeIP)}>
                  <Smartphone />
                  {tr('开启局域网连接')}
                </button>
              </>
            ) : (
              <p>{tr('暂未找到私网地址。请检查 Wi-Fi 或有线网络。')}</p>
            )}
            <details className="connect-help">
              <summary>{tr('使用自己的 HTTPS 地址')}</summary>
              <p>
                {tr('设置 ')}
                <code>CW_CONNECT_URL</code>
                {tr(' 并重启主机。将该地址转发到独立远程端口 ')}
                <code>4748</code>
                {tr('。请始终保留本机端口只供本机使用。')}
              </p>
              <p>
                {tr('只有出站连接时，可用 ')}
                <code>cw prepare-relay</code>
                {tr(' 准备自建转发。发布步骤见项目的 Connect 部署说明。')}
              </p>
            </details>
          </>
        ) : (
          <>
            <div className="line">
              <span className="muted wrap">{view.address}</span>
              <span className="push" />
              <button
                className="quiet"
                disabled={busy}
                onClick={() => manage({ kind: 'pause', paused: !view.paused })}
              >
                {view.paused ? <Play /> : <Pause />}
                {view.paused ? tr('恢复连接') : tr('暂停远程')}
              </button>
            </div>
            {!view.temporary && (
              <CheckAddress key={view.address} address={view.address} relay={view.relay} />
            )}
            {view.temporary && (
              <button className="quiet" disabled={busy} onClick={() => lan(null)}>
                {tr('关闭局域网入口')}
              </button>
            )}
            {!view.paused && (
              <>
                {pending.map((d) => (
                  <section className="verify-device" key={d.id}>
                    <strong>
                      {tr('{0} 正在申请{1}', d.label, d.access === 'view' ? tr('查看') : tr('控制'))}
                    </strong>
                    <div className="verification">{d.check}</div>
                    <p className="muted">
                      {tr('请核对另一端的数字。确认后，此设备可以访问当前空间。')}
                    </p>
                    <div className="actions">
                      <button
                        className="quiet"
                        disabled={busy}
                        onClick={() =>
                          manage({
                            kind: 'revoke',
                            deviceId: d.id,
                            expected: { state: 'pending', label: d.label },
                          })
                        }
                      >
                        {tr('拒绝')}
                      </button>
                      {d.access === 'control' && (
                        <button
                          className="secondary"
                          disabled={busy}
                          onClick={() => manage({ kind: 'approve', access: 'view', deviceId: d.id })}
                        >
                          {tr('仅允许查看')}
                        </button>
                      )}
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => manage({ kind: 'approve', access: d.access, deviceId: d.id })}
                      >
                        {tr('确认连接')}
                      </button>
                    </div>
                  </section>
                ))}
                {!pending.length &&
                  (invite ? (
                    <section className="qr">
                      {qr ? (
                        <img src={qr} width="176" height="176" alt={tr('配对二维码')} />
                      ) : (
                        <Spinner />
                      )}
                      <p>{tr('请用新设备扫码，或输入下面的一次性邀请码。')}</p>
                      <code>{invite.code}</code>
                      <small>
                        {tr('{0} 前有效', new Date(invite.expires).toLocaleTimeString(language()))}
                      </small>
                      <div className="actions">
                        <button className="quiet" onClick={() => display(undefined)}>
                          {tr('返回')}
                        </button>
                        <button
                          className="secondary"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(invite.url)
                              done(true)
                            } catch {
                              warn(tr('复制失败，请扫码或手动输入邀请码'))
                            }
                          }}
                        >
                          {copied ? <Check /> : <Copy />}
                          {copied ? tr('已复制') : tr('复制链接')}
                        </button>
                      </div>
                    </section>
                  ) : (
                    <>
                      {item && view.devices.some((d) => d.state === 'active') && (
                        <ContinueTask
                          url={view.address + '/#task=' + encodeURIComponent(item.task.id)}
                        />
                      )}
                      <label className="field">
                        {tr('新设备权限')}
                        <select
                          value={access}
                          onChange={(e) => setAccess(e.target.value === 'view' ? 'view' : 'control')}
                        >
                          <option value="control">{tr('可控制 · 可以发起和继续任务')}</option>
                          <option value="view">{tr('仅查看 · 可以阅读和下载')}</option>
                        </select>
                      </label>
                      {item && (
                        <label className="toggle">
                          <input
                            type="checkbox"
                            checked={keepTask}
                            onChange={(e) => openCurrent(e.target.checked)}
                          />
                          {tr('配对后打开当前任务')}
                        </label>
                      )}
                      <small className="muted">{tr('授权范围是当前工作空间，包含其他任务。')}</small>
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => manage({ kind: 'invite', access })}
                      >
                        <Smartphone />
                        {tr('生成配对码')}
                      </button>
                    </>
                  ))}
              </>
            )}
          </>
        )}
        {active.map((d) => {
          const code = deviceCode(d.id)
          const identifier = duplicates.has(code) ? d.id : code
          return (
            <div
              role="group"
              aria-label={d.label + ' · ' + identifier}
              className="directory-row"
              key={d.id}
            >
              <div className="pick-row">
                <Monitor />
                <span>
                  {d.label}
                  <small className="device-code">{identifier}</small>
                  <small>
                    {tr(
                      '{0} · 有效至 {1}',
                      d.access === 'control' ? tr('可控制') : tr('仅查看'),
                      new Date(d.expires).toLocaleDateString(language()),
                    )}
                  </small>
                </span>
              </div>
              {d.access === 'control' && (
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() => inspect({ device: d, kind: 'approvals' })}
                >
                  {tr('确认权限')}
                </button>
              )}
              <button
                className="quiet"
                disabled={busy}
                onClick={() => inspect({ device: d, kind: 'rename' })}
              >
                {tr('改名')}
              </button>
              <button
                className="quiet danger"
                disabled={busy}
                onClick={() => inspect({ device: d, kind: 'revoke' })}
              >
                {tr('撤销')}
              </button>
            </div>
          )
        })}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
