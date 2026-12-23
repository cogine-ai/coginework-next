/// <reference types="chrome" />
import { operate } from './operate.ts'
import type { WindowRequest, WindowResult } from '../protocol/window.ts'
import type { Handoff } from './extract.ts'

type Pending = { id: number; origin: string; until: number; clip: Handoff }
// A stopped worker loses its unread preview. Never write page contents to disk.
const pending = new Map<string, Pending>()
chrome.tabs.onRemoved.addListener((id) => {
  void forgetClosed(id).catch(() => {})
  for (const [nonce, item] of pending) if (item.id === id) pending.delete(nonce)
})

async function deliver(port: number, clip: Handoff) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error()
  const origin = 'http://127.0.0.1:' + port
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false })
  if (tab.id == null) throw Error()
  const nonce = crypto.randomUUID()
  pending.set(nonce, { id: tab.id, origin: new URL(origin).origin, until: Date.now() + 25000, clip })
  setTimeout(() => pending.delete(nonce), 25000)
  const hash = new URLSearchParams({ clip: nonce, bridge: chrome.runtime.id })
  try {
    await chrome.tabs.update(tab.id, { url: origin + '/#' + hash, active: true })
  } catch (error) {
    pending.delete(nonce)
    await chrome.tabs.remove(tab.id).catch(() => {})
    throw error
  }
}

chrome.runtime.onMessage.addListener((request, sender, send) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL('popup.html') ||
    !['preview', 'window'].includes(request?.kind)
  )
    return
  void (request.kind === 'window' ? grant(request) : deliver(request.port, request.clip)).then(
    () => send(true),
    () => send(false),
  )
  return true
})

chrome.runtime.onMessageExternal.addListener((request, sender, send) => {
  if (request?.kind !== 'take' || typeof request.nonce !== 'string') return
  const item = pending.get(request.nonce)
  if (
    !item ||
    item.until <= Date.now() ||
    sender.origin !== item.origin ||
    sender.tab?.id !== item.id ||
    sender.frameId !== 0
  ) {
    send(null)
    return
  }
  pending.delete(request.nonce)
  send(item.clip)
})

type Session = {
  owner: number
  target: number
  origin: string
  app: string
  expires: number
  label: string
  document: string
}
// Chrome suspends a Manifest V3 worker while a person is deciding. Keep
// the short-lived binding in browser memory, never the page or action data.
const session = chrome.storage.session
async function forgetClosed(tabId: number) {
  const entries = (await session.get(null)) as Record<string, Session>
  const keys = Object.keys(entries).filter((key) => {
    const s = entries[key]!
    return (
      key.startsWith('window:') && (s.owner === tabId || s.target === tabId || s.expires <= Date.now())
    )
  })
  if (keys.length) await session.remove(keys)
}
async function grant({
  target,
  url,
  port,
  doc,
}: {
  target: number
  url: string
  port: number
  doc: string
}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^https?:/.test(url)) throw Error()
  const source = await chrome.tabs.get(target)
  if (source.url !== url) throw Error()
  const app = 'http://127.0.0.1:' + port
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false })
  if (tab.id == null) throw Error()
  const control = crypto.randomUUID()
  const origin = new URL(url).origin
  const link: Session = {
    owner: tab.id,
    target,
    origin,
    app,
    expires: Date.now() + 1800000,
    label: new URL(url).host.slice(0, 160),
    document: doc,
  }
  try {
    await session.set({ ['window:' + control]: link })
    await chrome.tabs.update(tab.id, {
      url: app + '/#' + new URLSearchParams({ control, bridge: chrome.runtime.id }),
      active: true,
    })
  } catch (error) {
    await session.remove('window:' + control).catch(() => {})
    await chrome.tabs.remove(tab.id).catch(() => {})
    throw error
  }
}
async function dispatch(s: Session, r: WindowRequest): Promise<WindowResult> {
  if (r.action === 'focus') {
    const tab = await chrome.tabs.update(s.target, { active: true })
    if (tab) await chrome.windows.update(tab.windowId, { focused: true })
    return { state: 'ok', snapshot: { document: 'pause', title: '', body: '', controls: [] } }
  }
  const target = { tabId: s.target, ...(r.action === 'inspect' ? {} : { documentIds: [s.document] }) }
  const [result] = await chrome.scripting.executeScript({ target, func: operate, args: [r, s.origin] })
  if (!result?.result || !result.documentId) return { state: 'uncertain' }
  if (r.action === 'inspect' && result.result.state === 'ok') s.document = result.documentId
  return result.result
}
chrome.runtime.onMessageExternal.addListener((req, sender, send) => {
  if (req?.kind !== 'window' || typeof req.control !== 'string') return
  const key = 'window:' + req.control
  void session
    .get(key)
    .then(async (items) => {
      const link = items[key] as Session | undefined
      if (!link || sender.tab?.id !== link.owner || sender.frameId !== 0 || sender.origin !== link.app)
        return null
      if (req.close || link.expires <= Date.now()) {
        await session.remove(key)
        return req.close ? true : null
      }
      if (!req.request) return { label: link.label }
      const before = link.document
      const result = await dispatch(link, req.request)
      if (link.document !== before && (await session.get(key))[key]) await session.set({ [key]: link })
      return result
    })
    .then(send, () => send({ state: 'uncertain' }))
  return true
})
