/// <reference types="chrome" />
export type Slice = { label: string; data: string; format: 'csv' | 'txt' }
export type Capture = { title: string; source: string; items: Slice[]; warnings: string[] }
export type Handoff = Pick<Capture, 'title' | 'source'> & { item: Slice }

// Chrome executes a copy of this function in the top document's isolated world.
export function capture(): Capture {
  const items: Slice[] = []
  const warnings: string[] = []
  const max = 256000
  const url = new URL(location.href)
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('unsupported')
  const source = (url.origin + url.pathname).slice(0, 1024)
  const title = (document.title.trim() || url.hostname).slice(0, 120)
  const encoder = new TextEncoder()
  function add(label: string, format: 'csv' | 'txt', data: string) {
    if (!data.trim()) return
    if (data.length > max || encoder.encode(data).length > max) {
      warnings.push(chrome.i18n.getMessage('tooLarge', label))
      return
    }
    items.push({ label, format, data })
  }

  const selected = document.activeElement?.closest('input,textarea,select,[contenteditable]')
    ? ''
    : (getSelection()?.toString().trim() ?? '')
  if (selected) add(chrome.i18n.getMessage('selection'), 'txt', selected)
  const visible = (el: Element) =>
    el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
    !el.closest(
      '[aria-hidden="true"],[hidden],textarea,select,button,input,script,style,noscript,template',
    )
  const field = (value: string) => {
    const raw = value.replace(/\r?\n/g, ' ').trim()
    const safe = /^[=+@-]/.test(raw) && !/^[+-]?\d+(?:\.\d+)?$/.test(raw) ? "'" + raw : raw
    return /[",]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
  }
  // Work on a bounded set. Refuse ambiguous tables instead of silently shifting data.
  for (const [i, table] of Array.from(document.querySelectorAll('table')).slice(0, 8).entries()) {
    if (!visible(table)) continue
    const label = chrome.i18n.getMessage('table', String(i + 1))
    const rows: string[] = []
    let invalid = table.rows.length > 5000 || !!table.querySelector('table')
    let count = 0,
      width = 0
    for (let j = 0; !invalid && j < table.rows.length; j++) {
      const row = table.rows[j]!
      if (!visible(row)) continue
      const values: string[] = []
      if (row.cells.length > 200) {
        invalid = true
        break
      }
      for (const cell of row.cells) {
        if (!visible(cell)) continue
        if (
          cell.rowSpan !== 1 ||
          cell.colSpan !== 1 ||
          cell.querySelector('input,select,textarea,[contenteditable]')
        ) {
          invalid = true
          break
        }
        const v = field(cell.innerText)
        count += v.length + 1
        if (count > max) {
          invalid = true
          break
        }
        values.push(v)
      }
      if (!values.length) continue
      width ||= values.length
      if (values.length !== width) {
        invalid = true
        break
      }
      rows.push(values.join(','))
    }
    if (invalid) {
      warnings.push(chrome.i18n.getMessage('invalidTable', label))
      continue
    }
    if (rows.length)
      add(
        label + ' · ' + chrome.i18n.getMessage('dimensions', [String(rows.length), String(width)]),
        'csv',
        rows.join('\r\n') + '\r\n',
      )
  }
  const root = document.querySelector('article,main,[role="main"]') ?? document.body
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const blocks: string[] = []
  let length = 0,
    visited = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++visited > 18000 || length > max) {
      length = max + 1
      break
    }
    const value = node.textContent?.trim()
    const el = node.parentElement
    if (!value || !el || !visible(el) || el.closest('[contenteditable],nav,aside,footer')) continue
    blocks.push(value)
    length += value.length + 1
  }
  if (length > max) warnings.push(chrome.i18n.getMessage('longPage'))
  else add(chrome.i18n.getMessage('page'), 'txt', blocks.join('\n'))
  return { title, source, items, warnings }
}
