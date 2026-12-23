import { language } from '../i18n/language.ts'
import englishOrders from '../../examples/materials/orders.en.csv?raw'
import { tr } from '../i18n/workspace.ts'
import { recipeInput } from '../../src/protocol/analysis.ts'
import { useRef, useState, useEffect, useMemo, useLayoutEffect, type ClipboardEvent } from 'react'
import type { Resource } from '../../src/protocol/views.ts'
import { usesLocalTool } from '../../src/protocol/shortcuts.ts'
import { useDraftUploads } from './uploads.ts'
import { useDesk } from '../context.ts'
import type { Example } from '../Examples.tsx'
import { draftId, drafts, emptyDraft, isBlank, type Draft } from './drafts.ts'
import { stageText } from './paste.ts'
import { client, message } from './session.ts'

// This hook owns the draft for exactly one task, or one assistant's unsent task.
// Async operations must never restore a snapshot over a later edit.
export function useComposerDraft() {
  const { home, item, agent, mobile, toast } = useDesk()
  const task = item?.task
  const active = item?.turns.find((t) => t.id === task?.active)
  const draftKey = draftId(home, agent.id, task?.id)
  const preferred = task?.model ?? agent.model ?? home.preferred
  const storage = useMemo(
    () => drafts(localStorage, sessionStorage, draftKey, preferred),
    [draftKey, preferred],
  )
  const [draft, setDraft] = useState(() => {
    const d = storage.current()
    return !task && isBlank(d) ? emptyDraft(preferred) : d
  })
  const lastDefault = useRef(preferred)
  const [samplePending, upload] = useState(false)
  const [problem, notice] = useState('')
  const [revising, revise] = useState<{
    turnId: string
    attempt: number
    revision: number
    clearTarget?: boolean
  }>()
  // Inherited requirements belong to the active run, never the next draft.
  const target =
    draft.required ?? (revising ? (revising.clearTarget ? null : active?.required) : undefined)
  const [checking, markChecking] = useState(false)
  const [fixed, pin] = useState<string[]>([])
  const field = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const focused = useRef(true)
  const current = useRef(draft)
  const transfers = useDraftUploads(draftKey, storage, current, setDraft)
  const uploading = samplePending || transfers.pending
  const ime = useRef(false)
  const model = home.models.find((m) => m.id === draft.model)
  const method = home.methods.find((m) => m.id === draft.methodId)
  const skills = home.extensions.filter((s) => s.available && s.source === 'skill' && s.version)
  const skill = skills.find((s) => s.id === draft.skill?.id && s.version === draft.skill?.version)
  const direct =
    (!!method?.recipe && recipeInput(draft.text)) ||
    (!draft.methodId &&
      !draft.skill &&
      usesLocalTool(draft.text, [...draft.files, ...(draft.pastes ?? [])]))
  const local = draft.model === 'workbench'
  function replace(next: Draft) {
    current.current = next
    setDraft(next)
    if (!storage.update(next)) notice(tr('本页存储空间不足，草稿暂时无法保存。'))
  }
  function update(change: Partial<Draft>) {
    notice('')
    const next = { ...current.current, ...change }
    if (Object.hasOwn(change, 'methodId'))
      next.methodRevision = home.methods.find((m) => m.id === change.methodId)?.revision
    replace(next)
  }
  useEffect(() => {
    const before = lastDefault.current
    lastDefault.current = preferred
    if (!task && preferred !== before && current.current.model === before && isBlank(current.current))
      replace(emptyDraft(preferred))
  }, [preferred, task])
  const attach = (refs: Resource[]) =>
    update({ files: [...new Map([...current.current.files, ...refs].map((r) => [r.id, r])).values()] })
  // Set focus during the mount commit, before the first character can arrive.
  useLayoutEffect(() => {
    focused.current = true
    if (!mobile && !document.querySelector('dialog[open]'))
      field.current?.focus({ preventScroll: true })
    return () => {
      focused.current = false
    }
  }, [mobile])
  useLayoutEffect(() => {
    const el = field.current!
    el.style.height = '0px'
    el.style.height = el.scrollHeight + 'px'
  }, [draft.text])
  async function add(files: File[]) {
    if (!files.length || uploading) return
    notice('')
    try {
      await transfers.send(files)
    } catch (e) {
      if (focused.current) notice(message(e))
      else toast(message(e))
    } finally {
      if (fileInput.current) fileInput.current.value = ''
    }
  }
  async function choose(which: Example) {
    const original = current.current
    if (!isBlank(original)) return notice(tr('草稿里已有内容。请先发送或清空，再使用示例。'))
    upload(true)
    try {
      const text =
        which === 'table'
          ? tr('/表格 华东')
          : which === 'note'
            ? tr('/笔记 项目周会\n\n本周进展\n- 已完成第一版交互稿\n\n下周计划\n- 邀请三位同事试用')
            : tr('/海报 夏夜音乐会\n周六 19:30 · 湖畔公园')
      const sample =
        which !== 'table'
          ? undefined
          : language() === 'en'
            ? await client.upload('Orders.csv', new TextEncoder().encode(englishOrders))
            : await client.sample()
      if (!focused.current || current.current !== original) return
      update({ ...emptyDraft('workbench'), text, files: sample ? [sample] : [] })
      field.current?.focus()
    } catch (e) {
      notice(message(e))
    } finally {
      upload(false)
    }
  }
  function paste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const el = e.currentTarget
    if (e.defaultPrevented || el.readOnly || el.disabled || ime.current) return
    const data = e.clipboardData
    const selected = el.selectionStart !== el.selectionEnd
    const hasFile = data.files.length || Array.from(data.items).some((i) => i.kind === 'file')
    // Some spreadsheet applications supply both cells and a PNG of
    // the very same selection. Prefer usable cells only for that case.
    const spreadsheet =
      hasFile &&
      data.files.length === 1 &&
      data.files[0]?.type === 'image/png' &&
      /<table\b/i.test(data.getData('text/html'))
    if (!revising && !selected && (!hasFile || spreadsheet)) {
      const next = stageText(current.current, data.getData('text/plain'))
      if (next && (!hasFile || next.pastes?.at(-1)?.table) && storage.update(next)) {
        e.preventDefault()
        current.current = next
        setDraft(next)
        notice('')
        return
      }
    }
    if (data.files.length && !spreadsheet) {
      if (uploading) {
        notice(tr('正在添加文件，请稍后再粘贴。'))
        return
      }
      e.preventDefault()
      void add([...data.files])
    }
  }
  return {
    task,
    active,
    storage,
    draft,
    current,
    replace,
    update,
    setDraft,
    field,
    fileInput,
    focused,
    ime,
    checking,
    markChecking,
    uploading,
    problem,
    notice,
    revising,
    revise,
    target,
    fixed,
    pin,
    model,
    method,
    skills,
    skill,
    direct,
    local,
    choose,
    attach,
    receive: transfers.send,
    add,
    paste,
  }
}
export type ComposerDraft = ReturnType<typeof useComposerDraft>
