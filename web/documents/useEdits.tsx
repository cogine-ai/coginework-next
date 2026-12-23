import { RemoteError } from '../../src/protocol/client.ts'
import { useEffect, useRef, useState } from 'react'
import { Check, Save, MessagesSquare } from 'lucide-react'
import type { Artifact } from '../../src/protocol/views.ts'
import { canvasSchema, type Canvas } from '../../src/protocol/design.ts'
import { scope } from '../state/drafts.ts'
import { editionDrafts, type Stored } from '../state/edition.ts'
import { useDesk } from '../context.ts'
import { useEditionCommand } from '../useDocumentSave.ts'
import { message } from '../state/session.ts'
import { IconButton } from '../ui.tsx'
import '../styles/edits.css'

type Body = Stored<string> & { poster?: Canvas }
function restore(body: Stored<string> | null | undefined, kind?: Artifact['kind']): Body | undefined {
  if (!body || typeof body.value !== 'string') return
  if (kind === 'markdown' || kind === 'text') return body
  if (kind === 'design') {
    try {
      return { ...body, poster: canvasSchema.parse(JSON.parse(body.value)) }
    } catch {}
  }
}

// Document is keyed by the immutable file and edition. A change on another
// device updates artifact.version without changing this editor's save target.
export function useEdits(
  artifact: Artifact | undefined,
  version: number | undefined,
  editable: boolean,
  busy: boolean,
  lock: (value: boolean) => void,
  warn: (text: string) => void,
) {
  const { home, tool, toast } = useDesk()
  const submit = useEditionCommand()
  const [drafts] = useState(() =>
    artifact && version && editable
      ? editionDrafts(sessionStorage, scope(home), artifact.id, version)
      : undefined,
  )
  const [other] = useState(() => drafts?.other())
  const [body, write] = useState(() => restore(drafts?.body.get(), artifact?.kind))
  const [draft, note] = useState(() => drafts?.note.get())
  const [anchor, select] = useState(draft?.value.anchor ?? '')
  const [annotating, show] = useState(!!draft)
  const [volatile, mark] = useState(false)
  const [comparing, toggle] = useState(false)
  const [savingNote, markNote] = useState(false)
  const submitting = useRef(false)
  useEffect(() => {
    if (!volatile || (!body && !draft)) return
    const before = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', before)
    return () => window.removeEventListener('beforeunload', before)
  }, [volatile, !!body, !!draft])
  function change(value: string, poster?: Canvas) {
    if (!drafts) return
    const next = drafts.body.record(value)
    if (!next.saved) mark(true)
    write({ ...next.draft, poster })
  }
  function revise(text: string, position: string) {
    if (!drafts) return
    select(position)
    const next = drafts.note.record({ text, anchor: position })
    if (!next.saved) mark(true)
    note(next.draft)
  }
  function setAnchor(value: string) {
    if (savingNote) return
    if (annotating) revise(draft?.value.text ?? '', value)
    else select(value)
  }
  function clearNote() {
    if (draft) drafts?.note.clear(draft.id)
    note(null)
    select('')
    show(false)
  }
  async function saveNote() {
    if (!artifact || !version || !draft || !draft.value.text.trim() || savingNote) return
    warn('')
    markNote(true)
    try {
      const { active } = await submit(
        {
          kind: 'artifact.note',
          taskId: artifact.taskId,
          version,
          artifactId: artifact.id,
          ...draft.value,
        },
        draft.id,
      )
      if (active) clearNote()
      else drafts?.note.clear(draft.id)
    } catch (e) {
      warn(message(e))
    } finally {
      markNote(false)
    }
  }
  async function saveVersion(asCopy = false) {
    if (!artifact || !version || !body || !editable || busy || submitting.current) return
    const copy = body.pending ? body.pending === 'copy' : asCopy
    if (staleText && !copy && !body.pending) {
      warn('已有更新，请对照新版后另存副本。')
      return
    }
    const target = copy ? 'copy' : 'version'
    if (!drafts?.body.pending(body.id, target)) mark(true)
    submitting.current = true
    lock(true)
    warn('')
    try {
      const { receipt, active } = await submit(
        {
          kind: 'artifact.edit',
          taskId: artifact.taskId,
          version,
          artifactId: artifact.id,
          text: body.value,
          ...(copy ? { asCopy: true as const } : {}),
        },
        copy ? 'copy-' + body.id : body.id,
        !!body.pending,
      )
      drafts?.body.clear(body.id)
      if (active) {
        toggle(false)
        write(undefined)
        tool({ type: 'artifact', id: receipt.entityId!, version: receipt.revision })
        toast(copy ? '已另存副本' : '成果已保存')
      }
    } catch (e) {
      if (e instanceof RemoteError && e.status < 500 && (!body.pending || e.code === 'withdrawn')) {
        const original = drafts?.body.pending(body.id, undefined)
        if (e.code === 'withdrawn' && (original || !drafts?.body.get())) change(body.value, body.poster)
      } else write({ ...body, pending: target })
      warn(message(e))
    } finally {
      submitting.current = false
      lock(false)
    }
  }
  const stale = !!artifact && version !== artifact.version
  const staleText = stale && !!body && !body.poster
  const draftVersion = artifact?.editions.some((e) => e.version === other) ? other : undefined
  const saving = busy || savingNote
  return {
    annotating,
    setAnchor,
    edit: body?.value,
    confirming: !!body?.pending,
    comparing: comparing && staleText,
    poster: body?.poster,
    change,
    saveVersion,
    noteButton: editable && artifact && version && !body && (
      <IconButton label="添加批注" disabled={savingNote} onClick={() => show(!annotating)}>
        <MessagesSquare />
      </IconButton>
    ),
    saveButtons: body?.pending ? (
      <button className="primary" disabled={saving || !editable} onClick={() => void saveVersion()}>
        核对保存
      </button>
    ) : (
      body && (
        <>
          <button
            className="quiet"
            disabled={saving}
            onClick={() => {
              drafts?.body.clear(body.id)
              toggle(false)
              write(undefined)
              warn('')
            }}
          >
            放弃修改
          </button>
          <button
            className="primary"
            disabled={saving || !editable}
            onClick={() => void saveVersion(staleText)}
          >
            <Save />
            {staleText ? '另存副本' : '保存'}
          </button>
        </>
      )
    ),
    banner: body?.pending ? (
      <div className="edition-state" role="status">
        尚未收到保存结果。核对后可打开已保存的文件，或继续编辑未送达的草稿。
      </div>
    ) : body || (annotating && draft) ? (
      <div className="edition-state" role="status">
        <span>
          {volatile
            ? '暂存失败，离开前请保存'
            : stale
              ? '正在编辑第 ' + version + ' 版，最新为第 ' + artifact?.version + ' 版'
              : '草稿已留在本页，尚未保存'}
        </span>
        {staleText ? (
          <button aria-pressed={comparing} onClick={() => toggle((value) => !value)}>
            {comparing ? '返回草稿' : '对照新版'}
          </button>
        ) : (
          body &&
          editable && (
            <button disabled={saving} onClick={() => void saveVersion(true)}>
              另存副本
            </button>
          )
        )}
      </div>
    ) : draftVersion && artifact && editable ? (
      <div className="edition-state" role="status">
        <span>第 {draftVersion} 版有未保存的修改</span>
        <button onClick={() => tool({ type: 'artifact', id: artifact.id, version: draftVersion })}>
          继续编辑草稿
        </button>
      </div>
    ) : null,
    noteForm: editable && annotating && artifact && version && (
      <form
        className="add-note"
        onSubmit={(e) => {
          e.preventDefault()
          void saveNote()
        }}
      >
        <input
          aria-label="批注位置"
          placeholder="选中一段文字或点击表格单元格…"
          value={anchor}
          maxLength={300}
          disabled={savingNote}
          onChange={(e) => setAnchor(e.target.value)}
        />
        <textarea
          aria-label="批注内容"
          autoFocus
          disabled={savingNote}
          value={draft?.value.text ?? ''}
          placeholder="写下需要调整的地方…"
          onChange={(e) => revise(e.target.value, anchor)}
        />
        <div className="actions">
          <small>第 {version} 版</small>
          <button type="button" className="quiet" disabled={savingNote} onClick={clearNote}>
            取消
          </button>
          <button className="primary" disabled={!draft?.value.text.trim() || savingNote}>
            <Check />
            保存批注
          </button>
        </div>
      </form>
    ),
  }
}
