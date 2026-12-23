/// <reference types="chrome" />
import { capture, type Handoff } from './extract.ts'
const port = document.querySelector<HTMLInputElement>('#port')!
const choice = document.querySelector<HTMLSelectElement>('#choice')!
const submit = document.querySelector<HTMLButtonElement>('#submit')!
const status = document.querySelector<HTMLElement>('#status')!
const preview = document.querySelector<HTMLElement>('pre')!

document.documentElement.lang = /^zh(?:[-_]|$)/i.test(chrome.i18n.getMessage('@@ui_locale'))
  ? 'zh-CN'
  : 'en'
for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]'))
  el.textContent = chrome.i18n.getMessage(el.dataset.i18n!)
preview.setAttribute('aria-label', chrome.i18n.getMessage('preview'))

async function read(tabId: number) {
  const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func: capture })
  if (!injection?.documentId || !injection.result) throw Error()
  return { doc: injection.documentId, ...injection.result }
}
async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const tabId = tab?.id
  if (tabId == null) throw Error()
  const snap = await read(tabId)
  const saved = await chrome.storage.local.get('port')
  port.value = String(saved.port ?? 4747)
  document.querySelector('h1')!.textContent = snap.title
  document.querySelector('small')!.textContent = snap.source
  const grant = document.querySelector<HTMLButtonElement>('#control')!
  if (tab?.url && /^https?:/.test(tab.url)) {
    grant.disabled = false
    grant.onclick = async () => {
      grant.disabled = true
      try {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
        if (active?.id !== tabId || active.url !== tab.url) throw Error()
        const ok = await chrome.runtime.sendMessage({
          kind: 'window',
          target: tabId,
          url: tab.url,
          doc: snap.doc,
          port: port.valueAsNumber,
        })
        if (!ok) throw Error()
        window.close()
      } catch {
        status.textContent = chrome.i18n.getMessage('connectionFailed')
        grant.disabled = false
      }
    }
  }
  if (!snap.items.length) {
    status.textContent = snap.warnings.join(' ') || chrome.i18n.getMessage('empty')
    return
  }
  for (const [i, item] of snap.items.entries()) choice.add(new Option(item.label, String(i)))
  choice.disabled = false
  function show() {
    const data = snap.items[choice.selectedIndex]!.data
    preview.textContent = data
    status.textContent = snap.warnings.join(' ')
    submit.disabled = false
  }
  choice.onchange = show
  show()
  document.querySelector('form')!.onsubmit = async (event) => {
    event.preventDefault()
    if (submit.disabled) return
    submit.disabled = true
    choice.disabled = true
    status.textContent = chrome.i18n.getMessage('checking')
    const item = snap.items[choice.selectedIndex]!
    try {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true })
      if (active?.id !== tabId || active.url !== tab?.url) throw Error()
      const latest = await read(tabId)
      const fresh = latest.items.find((entry) => entry.label === item.label)
      if (
        snap.doc !== latest.doc ||
        snap.source !== latest.source ||
        snap.title !== latest.title ||
        !fresh ||
        fresh.data !== item.data
      )
        throw Error()
    } catch {
      status.textContent = chrome.i18n.getMessage('changed')
      return
    }
    try {
      const clip: Handoff = { title: snap.title, source: snap.source, item }
      await chrome.storage.local.set({ port: port.valueAsNumber })
      const ok = await chrome.runtime.sendMessage({ kind: 'preview', clip, port: port.valueAsNumber })
      if (!ok) throw Error()
      window.close()
    } catch {
      status.textContent = chrome.i18n.getMessage('unavailable')
      submit.disabled = false
      choice.disabled = false
    }
  }
}
void init().catch(() => {
  status.textContent = chrome.i18n.getMessage('unsupported')
})
