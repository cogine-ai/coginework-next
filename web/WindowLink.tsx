import { tr } from './i18n/devices.ts'
import { useEffect } from 'react'
import { Monitor, X } from 'lucide-react'
import { useDesk } from './context.ts'
import {
  armWindow,
  connectBrowser,
  detachWindow,
  pauseWindow,
  usedWindow,
  useWindowLink,
} from './state/window.ts'
import { message } from './state/session.ts'
export function WindowLink() {
  const { toast, item } = useDesk()
  const state = useWindowLink()
  useEffect(() => {
    void connectBrowser(toast).catch((e) => toast(message(e)))
  }, [toast])
  if (!state) return null
  const current = state.armed === (item?.task.id ?? 'new')
  return (
    <section className="window-link" aria-label={tr('已连接窗口')}>
      <Monitor size={16} />
      <span className="ellipsis" title={state.label}>
        {state.label}
      </span>
      {state.handoff ? (
        <strong>{tr('请处理后在对话中交还')}</strong>
      ) : (
        <>
          {!state.paused && !item?.task.active && (
            <button
              className={current ? 'secondary' : 'primary'}
              onClick={() => (current ? usedWindow(state.lease) : armWindow(item?.task.id))}
            >
              {current ? tr('下一条已附上 · 取消') : tr('附到下一条消息')}
            </button>
          )}
          <button
            className="quiet"
            onClick={() => void pauseWindow(!state.paused).catch((e) => toast(message(e)))}
          >
            {state.paused ? tr('交回助手') : tr('我来接管')}
          </button>
        </>
      )}
      <button className="quiet" aria-label={tr('断开窗口')} onClick={detachWindow}>
        <X size={16} />
      </button>
    </section>
  )
}
