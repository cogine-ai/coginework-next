import { tr } from '../i18n/devices.ts'
import { useSyncExternalStore } from 'react'
import type { WindowRequest, WindowResult } from '../../src/protocol/window.ts'
import { client, message } from './session.ts'

type Companion = {
  target: 'desktop' | 'browser'
  label: string
  request: (r: WindowRequest) => Promise<WindowResult>
  end: () => void
}
type View = { lease: string; label: string; paused: boolean; armed?: string; handoff?: boolean }
let state: View | undefined
let stop: (() => void) | undefined
const listeners = new Set<() => void>()
function subscribe(f: () => void) {
  listeners.add(f)
  return () => {
    listeners.delete(f)
  }
}
function show(v?: View) {
  state = v
  for (const fn of listeners) fn()
}
export const useWindowLink = () => useSyncExternalStore(subscribe, () => state)
export function armWindow(taskId?: string) {
  if (state) show({ ...state, armed: taskId ?? 'new' })
}
export function usedWindow(lease: string) {
  if (state?.lease === lease) show({ ...state, armed: undefined })
}
export function detachWindow() {
  stop?.()
}
export async function pauseWindow(paused: boolean) {
  const current = state
  if (!current) return
  await client.window({ kind: 'pause', lease: current.lease, paused })
  if (state?.lease === current.lease) show({ ...state, paused })
}
export async function attachWindow(device: Companion, warn: (m: string) => void) {
  detachWindow()
  const { lease } = await client.window({ kind: 'attach', target: device.target, label: device.label })
  const controller = new AbortController()
  const signal = controller.signal
  show({ lease, label: device.label, paused: false })
  const end = () => {
    if (signal.aborted) return
    controller.abort()
    window.removeEventListener('pagehide', end)
    if (state?.lease === lease) {
      show()
      stop = undefined
    }
    device.end()
    void client.window({ kind: 'release', lease }).catch(() => {})
  }
  stop = end
  window.addEventListener('pagehide', end)
  async function listen() {
    while (!signal.aborted) {
      const { request, paused } = await client.window({ kind: 'poll', lease }, signal)
      if (!state || state.lease !== lease || signal.aborted) return
      show({ ...state, paused, handoff: paused && (request?.action === 'focus' || state.handoff) })
      if (!request) continue
      const result =
        paused && request.action !== 'focus'
          ? { state: 'closed' as const }
          : await device.request(request)
      if (!signal.aborted)
        await client.window({ kind: 'result', lease, id: request.id, result }, signal)
    }
  }
  void listen().catch((error) => {
    if (!signal.aborted) warn(tr('窗口连接结束。{0}', message(error)))
    end()
  })
}
export async function connectBrowser(warn: (m: string) => void) {
  const query = new URLSearchParams(location.hash.slice(1))
  const control = query.get('control')
  const bridge = query.get('bridge')
  if (!control || !bridge || !/^[a-p]{32}$/.test(bridge) || location.hostname !== '127.0.0.1') return
  history.replaceState(null, '', location.pathname)
  async function call<T>(body: object): Promise<T> {
    const result = await chrome.runtime.sendMessage(bridge!, { kind: 'window', control, ...body })
    if (!result) throw Error(tr('请在目标标签页重新打开扩展。'))
    return result as T
  }
  const { label } = await call<{ label: string }>({})
  await attachWindow(
    {
      target: 'browser',
      label,
      request: (r) => call({ request: r }),
      end: () => void call({ close: true }).catch(() => {}),
    },
    warn,
  )
}
export async function connectDesktop(warn: (m: string) => void) {
  const api = window.cogine
  if (!api?.selectWindow) return
  const target = await api.selectWindow()
  if (!target) return
  await attachWindow(
    {
      target: 'desktop',
      label: target.label,
      request: (r) => api.operateWindow!(target.id, r),
      end: () => api.releaseWindow!(target.id),
    },
    warn,
  )
}
