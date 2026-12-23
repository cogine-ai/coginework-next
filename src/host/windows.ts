import type {
  WindowRequest,
  WindowResult,
  WindowAction,
  WindowSnapshot,
  WindowSearch,
} from '../protocol/window.ts'
import { key } from './store.ts'
import { check, WorkError } from './errors.ts'

type Pending = {
  request: WindowRequest
  issued: boolean
  resolve: (result: WindowResult) => void
}
type Link = {
  target: 'desktop' | 'browser'
  label: string
  expires: number
  paused: boolean
  call?: Pending
  notify?: () => void
  last?: { turnId: string; revision: number; page: WindowSnapshot }
  handoff?: string
}
// A lease only exists while the owner has a particular companion open.
// A delivered click is never handed out a second time, even on a dropped poll.
export class WindowHub {
  private links = new Map<string, Link>()
  attach(target: Link['target'], label: string) {
    for (const [id, l] of this.links) if (l.expires <= Date.now()) this.release(id)
    check(this.links.size < 16, 'window_limit', '请先关闭其他窗口连接。')
    const lease = key()
    this.links.set(lease, { target, label, expires: Date.now() + 30 * 60_000, paused: false })
    return { lease, paused: false }
  }
  info(lease: string) {
    const link = this.links.get(lease)
    if (link && link.expires <= Date.now()) this.release(lease)
    check(link && this.links.has(lease), 'window_missing', '窗口已断开，请重新连接。')
    return link
  }
  release(lease: string) {
    const link = this.links.get(lease)
    this.links.delete(lease)
    link?.notify?.()
    if (link?.call) link.call.resolve({ state: link.call.issued ? 'uncertain' : 'closed' })
  }
  close() {
    for (const lease of this.links.keys()) this.release(lease)
  }
  pause(lease: string, paused: boolean, handoff?: string) {
    const l = this.info(lease)
    if (l.paused === paused && l.handoff === handoff) return
    l.paused = paused
    l.handoff = handoff
    delete l.last
    if (paused && l.call) l.call.resolve({ state: l.call.issued ? 'uncertain' : 'closed' })
    l.notify?.()
  }
  async poll(lease: string, signal?: AbortSignal) {
    const l = this.info(lease)
    if (!l.call || l.call.issued) {
      check(!l.notify, 'window_busy', '已有工作台正在读取本窗口。')
      await new Promise<void>((resolve) => {
        const end = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', end)
          delete l.notify
          resolve()
        }
        const timer = setTimeout(end, 12000)
        l.notify = end
        signal?.addEventListener('abort', end, { once: true })
        if (signal?.aborted) end()
      })
    }
    if (!signal?.aborted && l.call && !l.call.issued) {
      l.call.issued = true
      return l.call.request
    }
  }
  resolve(lease: string, id: string, result: WindowResult) {
    const link = this.info(lease)
    check(link.call?.issued && link.call.request.id === id, 'window_stale', '该窗口请求已过期。')
    link.call.resolve(result)
  }
  async call(
    lease: string,
    action: WindowAction | { action: 'focus' } | ({ action: 'inspect' } & WindowSearch),
    signal?: AbortSignal,
  ) {
    const l = this.info(lease)
    const focus = action.action === 'focus'
    check(focus || !l.paused, 'window_paused', '用户正在接管窗口，请等待交还。')
    check(!l.call, 'window_busy', '该窗口仍在操作，请等待读回。')
    const before = 'control' in action ? l.last?.page : undefined
    if ('control' in action) check(before, 'window_changed', '请先读取当前界面。')
    const result = await new Promise<WindowResult>((resolve) => {
      const finish = (r: WindowResult) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        delete l.call
        resolve(r)
      }
      const cancel = () => finish({ state: l.call?.issued ? 'uncertain' : 'closed' })
      const timer = setTimeout(cancel, 16000)
      l.call = {
        request: { id: key(), ...action, ...(before ? { before } : {}) },
        issued: false,
        resolve: finish,
      }
      signal?.addEventListener('abort', cancel, { once: true })
      if (signal?.aborted) cancel()
      l.notify?.()
    })
    if (result.state === 'changed' || result.state === 'closed') {
      delete l.last
      throw new WorkError(
        'effect_rejected',
        result.state === 'closed'
          ? '窗口已断开或由用户接管，未操作。'
          : '页面或控件已变化，未操作，请重新读取窗口。',
      )
    }
    if (result.state !== 'ok' || !result.snapshot) {
      delete l.last
      throw new WorkError('delivery_unknown', '无法确认窗口状态，请用户核对，勿重复操作。')
    }
    return result.snapshot
  }
}
