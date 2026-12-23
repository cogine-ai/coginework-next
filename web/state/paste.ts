import { tr } from '../i18n/workspace.ts'
import type { Draft } from './drafts.ts'

export type Paste = { name: string; text: string; table?: { rows: number; columns: number } }
export const attachmentCount = (draft: Draft) => draft.files.length + (draft.pastes?.length ?? 0)
const inlineLimit = 10000
// Reserve room in ordinary session storage for other fields, other tasks
// and outbox receipts. If storage refuses a write, keep the native paste.
const maxStaged = 1_000_000

function cells(text: string) {
  if (!text.includes('\t')) return
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/)
  if (lines.length < 2) return
  const columns = lines[0]!.split('\t').length
  if (columns < 2 || !lines.every((row) => row.split('\t').length === columns)) return
  return { rows: lines.length, columns }
}
export function stageText(draft: Draft, text: string): Draft | undefined {
  const previous = draft.pastes ?? []
  if (
    !text ||
    attachmentCount(draft) >= 24 ||
    text.length > maxStaged ||
    text.length + previous.reduce((size, p) => size + p.text.length, 0) > maxStaged
  )
    return
  // Keep commands, code, note bodies and instructions under the caret.
  const command = draft.text.trimStart()
  if (
    /^\/|^__loop__/.test(text.trimStart()) ||
    /^__loop__/.test(command) ||
    (command.startsWith('/') && !/^\/(?:阅读|read|表格|report)(?:\s|$)/.test(command)) ||
    draft.text.split('```').length % 2 === 0
  )
    return
  const table = cells(text)
  if (!table && (text.length <= inlineLimit || /^\/(?:表格|report)/.test(command))) return
  const names = new Set([...draft.files, ...previous].map((p) => p.name))
  const base = table ? tr('粘贴的表格') : tr('粘贴的文本')
  const extension = table ? '.tsv' : '.txt'
  let name = base + extension
  for (let n = 2; names.has(name); n++) name = base + '-' + n + extension
  return { ...draft, pastes: [...previous, { name, text, table }] }
}
