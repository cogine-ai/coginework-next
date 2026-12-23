import { tr } from '../i18n/workspace.ts'
import { useLayoutEffect, useState, type RefObject } from 'react'
import type { Resource } from '../../src/protocol/views.ts'
import type { Draft, drafts } from './drafts.ts'
import { attachmentCount } from './paste.ts'
import { client, message } from './session.ts'

// One active upload group per tab and draft. A task change can remove the
// editor, so the transfer belongs to the draft, not the original component.
type Editor = { current: RefObject<Draft>; add: (next: Draft) => void; busy: (value: boolean) => void }
type Transfer = { editor?: Editor }
const transfers = new Map<string, Transfer>()

export function useDraftUploads(
  key: string,
  storage: ReturnType<typeof drafts>,
  current: RefObject<Draft>,
  setDraft: (d: Draft) => void,
) {
  const [pending, busy] = useState(() => transfers.has(key))
  useLayoutEffect(() => {
    const transfer = transfers.get(key)
    if (transfer) transfer.editor = { current, add: setDraft, busy }
    busy(!!transfer)
    return () => {
      const transfer = transfers.get(key)
      if (transfer?.editor?.current === current) delete transfer.editor
    }
  }, [key, current, setDraft])

  async function send(files: File[]) {
    if (!files.length) return
    if (transfers.has(key)) throw Error(tr('文件仍在上传，请稍后再试。'))
    if (attachmentCount(current.current) + files.length > 24)
      throw Error(tr('一条消息最多附加 24 个文件'))
    // Bind this tab's snapshot before leaving an empty editor. A second tab
    // may have its own, more recent draft in shared local storage.
    const start = current.current
    const saved = storage.update(start)
    const transfer: Transfer = { editor: { current, add: setDraft, busy } }
    transfers.set(key, transfer)
    busy(true)
    try {
      const refs: Resource[] = []
      for (const file of files) refs.push(await client.upload(file.name || tr('粘贴的图片.png'), file))
      const active = transfer.editor
      const base = active?.current.current ?? (saved ? storage.current() : undefined)
      if (!base) throw Error(tr('草稿未能保存在本机，请重新添加文件。'))
      const next = {
        ...base,
        files: [...new Map([...base.files, ...refs].map((f) => [f.id, f])).values()],
      }
      if (attachmentCount(next) > 24) throw Error(tr('一条消息最多附加 24 个文件，请先整理附件。'))
      if (!storage.update(next)) throw Error(tr('本页存储空间不足，请清理后再添加文件。'))
      if (active) {
        active.current.current = next
        active.add(next)
      }
    } catch (e) {
      throw Error(message(e))
    } finally {
      transfers.delete(key)
      transfer.editor?.busy(false)
    }
  }
  return { pending, send }
}
