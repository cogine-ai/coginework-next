import { startLanguage, useLanguage } from './i18n/language.ts'
import { LanguageSelect } from './i18n/LanguageSelect.tsx'
import { tr } from './i18n/workspace.ts'
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, MonitorSmartphone, RefreshCw } from 'lucide-react'
import type { PairStatus } from '../src/protocol/connect.ts'
import { randomId } from '../src/protocol/envelope.ts'
import { client, message, Session } from './state/session.ts'
import { Brand, Spinner } from './ui.tsx'
import { scope } from './state/drafts.ts'
import { App } from './App.tsx'
import './styles/base.css'
import './styles/work.css'
import './styles/panels.css'
import './styles/mobile.css'

const destination = new URLSearchParams(location.hash.slice(1))
const code = destination.get('pair') ?? ''
if (code) {
  const target = destination.get('task')
  history.replaceState(
    null,
    '',
    location.pathname + (target && /^[a-zA-Z0-9_-]{1,100}$/.test(target) ? '#task=' + target : ''),
  )
}
document.documentElement.dataset.platform = window.cogine?.platform ?? 'web'
const scheme = matchMedia('(prefers-color-scheme: dark)')
function applyTheme() {
  const theme = localStorage.getItem('cw.theme') ?? 'auto'
  document.documentElement.dataset.theme =
    theme === 'auto' ? (scheme.matches ? 'dark' : 'light') : theme
}
scheme.addEventListener('change', applyTheme)
window.addEventListener('storage', applyTheme)
window.addEventListener('cw-theme', applyTheme)
applyTheme()

function Root() {
  // Rerender the existing tree on locale changes. Keep the session, editing
  // state, pending requests and drafts mounted.
  const { preference } = useLanguage()
  const [session, setSession] = useState<Session>()
  const [status, setStatus] = useState<PairStatus>()
  const [failure, setFailure] = useState<{ cause: unknown } | 'retrying'>()
  const error =
    failure === 'retrying' ? tr('无法联系主机，正在重新连接…') : failure && message(failure.cause)
  const [loading, setLoading] = useState(true)
  const [invite, setInvite] = useState(code)
  const [customLabel, setLabel] = useState<string>()
  const label =
    customLabel ??
    (/iPhone/.test(navigator.userAgent)
      ? 'iPhone'
      : /Android/.test(navigator.userAgent)
        ? tr('Android 手机')
        : tr('网页浏览器'))
  function changed(s: PairStatus) {
    setStatus(s)
    setSession(undefined)
  }
  async function start() {
    setFailure(undefined)
    setLoading(true)
    try {
      const { local } = await client.session()
      if (!local) {
        const remote = await client.pairStatus()
        if (remote.state !== 'active') {
          changed(remote)
          return
        }
      }
      const home = await client.home()
      setSession(new Session(home, changed))
    } catch (e) {
      setFailure({ cause: e })
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void start()
  }, [])
  useEffect(() => {
    if (!session || window.cogine || !navigator.serviceWorker || !isSecureContext) return
    const { home } = session.get()
    let active = true
    void import('./sharing/inbox.ts')
      .then(async ({ bindInbox }) => {
        if (!active) return
        await bindInbox(home.access === 'view' ? '' : scope(home))
        await navigator.serviceWorker.register('/share-worker.js', {
          scope: '/receive/',
          type: 'module',
        })
      })
      .catch(() => {
        /* Manual attachment and native downloads work without share targets. */
      })
    return () => {
      active = false
    }
  }, [session])
  useEffect(() => {
    if (!session || window.cogine || !navigator.serviceWorker || !isSecureContext) return
    void import('./sharing/inbox.ts')
      .then(({ setInboxLanguage }) => setInboxLanguage(preference))
      .catch(() => {
        /* Offline pages can still use the browser language. */
      })
  }, [session, preference])
  useEffect(() => {
    if (session || (status?.state !== 'pending' && status?.state !== 'paused')) return
    const expected = status.state
    const control = new AbortController()
    let timer: number | undefined
    const check = async () => {
      const began = performance.now()
      try {
        const s = await client.pairStatus(
          expected,
          AbortSignal.any([control.signal, AbortSignal.timeout(25000)]),
        )
        if (control.signal.aborted) return
        setFailure(undefined)
        if (s.state === 'active') await start()
        else if (s.state !== expected) {
          setStatus(s)
          return
        }
      } catch {
        if (control.signal.aborted) return
        setFailure('retrying')
      }
      // Older hosts answer right away. Bound retries and allow just one request in flight.
      if (!control.signal.aborted)
        timer = window.setTimeout(check, Math.max(0, 1600 - (performance.now() - began)))
    }
    void check()
    return () => {
      control.abort()
      clearTimeout(timer)
    }
  }, [status, session])
  if (session) return <App session={session} />
  const pending = status?.state === 'pending'
  return (
    <main className="welcome">
      <div className="pair-box">
        <Brand />
        {loading ? (
          <p className="line">
            <Spinner />
            {tr('正在连接工作台…')}
          </p>
        ) : status ? (
          <>
            <MonitorSmartphone className="pair-symbol" size={38} />
            {pending ? (
              <>
                <h1>{tr('请在主机上确认')}</h1>
                <p>{tr('核对两端显示的数字相同，再允许「{0}」连接。', status.device.label)}</p>
                <div className="verification">{status.device.check}</div>
              </>
            ) : status.state === 'paused' ? (
              <>
                <h1>{tr('远程访问已暂停')}</h1>
                <p>{tr('请在主机上恢复远程访问，此处会自动尝试重连。')}</p>
              </>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault()
                  setLoading(true)
                  setFailure(undefined)
                  try {
                    const id = 'cw.install.' + invite
                    const installation = sessionStorage.getItem(id) ?? randomId() + randomId()
                    sessionStorage.setItem(id, installation)
                    const device = await client.pair({ code: invite, label, installation })
                    sessionStorage.removeItem(id)
                    setStatus({ state: device.state, device })
                  } catch (e) {
                    setFailure({ cause: e })
                  } finally {
                    setLoading(false)
                  }
                }}
              >
                <h1>{tr('连接到工作台')}</h1>
                <small className="muted wrap">{location.host}</small>
                <p>
                  {status.state === 'revoked'
                    ? tr('原连接已撤销，请申请新的邀请。')
                    : status.state === 'expired'
                      ? tr('配对已过期，请重新扫码。')
                      : tr('在主机的「连接设备」中获取一次性邀请码。')}
                </p>
                <label className="field">
                  {tr('设备名称')}
                  <input
                    required
                    value={label}
                    maxLength={80}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
                <label className="field">
                  {tr('邀请码')}
                  <input
                    required
                    autoComplete="off"
                    value={invite}
                    onChange={(e) => setInvite(e.target.value)}
                  />
                </label>
                <button className="primary" type="submit">
                  {tr('申请连接 ')}
                  <ArrowRight />
                </button>
              </form>
            )}
          </>
        ) : (
          <>
            <h1>{tr('暂时连不上主机')}</h1>
            <button className="secondary" onClick={() => void start()}>
              <RefreshCw />
              {tr('重试')}
            </button>
          </>
        )}
        {!loading && <LanguageSelect />}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </main>
  )
}

void startLanguage().then(() => {
  createRoot(document.getElementById('root')!).render(<Root />)
})
