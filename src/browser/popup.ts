/// <reference types="chrome" />
import { capture, type Handoff } from './extract.ts'
const port = document.querySelector<HTMLInputElement>('#port')!
const choice = document.querySelector<HTMLSelectElement>('#choice')!
const submit = document.querySelector<HTMLButtonElement>('#submit')!
const status = document.querySelector<HTMLElement>('#status')!
const preview = document.querySelector<HTMLElement>('pre')!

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
        status.textContent = '连接失败。请在目标页面重新打开扩展。'
        grant.disabled = false
      }
    }
  }
  if (!snap.items.length) {
    status.textContent = snap.warnings.join(' ') || '这一页没有可读内容。请选择文字后重试。'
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
    status.textContent = '正在核对页面…'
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
      status.textContent = '原页面已变化。请回到该标签页重新打开扩展，核对后再发送。'
      return
    }
    try {
      const clip: Handoff = { title: snap.title, source: snap.source, item }
      await chrome.storage.local.set({ port: port.valueAsNumber })
      const ok = await chrome.runtime.sendMessage({ kind: 'preview', clip, port: port.valueAsNumber })
      if (!ok) throw Error()
      window.close()
    } catch {
      status.textContent = '工作台暂时无法打开，请核对本机端口后重试。'
      submit.disabled = false
      choice.disabled = false
    }
  }
}
void init().catch(() => {
  status.textContent = '请在普通网页打开扩展。浏览器内置页面、文件和应用商店无法读取。'
})
