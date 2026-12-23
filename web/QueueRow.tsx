import { targetLabel } from './i18n/labels.ts'
import { tr } from './i18n/conversation.ts'
import { useState, useRef } from 'react'
import {
  Check as CheckMark,
  Clock3,
  Activity,
  Pencil,
  SendHorizontal,
  X,
  Play,
  Pause,
  Paperclip,
  Plus,
} from 'lucide-react'
import type { Resource, Turn } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'
import { Requirement } from './Requirement.tsx'
import { useDesk } from './context.ts'
import { IconButton } from './ui.tsx'
import { read, save, scope } from './state/drafts.ts'

type Edit = { required?: Turn['required']; text: string; files: Resource[]; revision: number }
export function QueueRow({ turn, files }: { turn: Turn; files: Resource[] }) {
  const { act, send, item, canEdit, toast, home, owner, modal } = useDesk()
  const id = scope(home) + '.queue.' + turn.id
  const target = { taskId: turn.taskId, turnId: turn.id }
  const [busy, lock] = useState(false)
  const [draft, set] = useState<Edit | undefined>(() => {
    const stored = read<Edit | null>(sessionStorage, id, null)
    if (stored && turn.held && stored.revision === turn.revision) return stored
  })
  const file = useRef<HTMLInputElement>(null)
  const ref = useRef(draft)
  const conflict = !!draft && turn.revision > draft.revision
  function edit(next?: Edit) {
    set(next)
    ref.current = next
    if (!save(sessionStorage, id, next)) toast(tr('当前修改只会保留到页面关闭'))
  }
  async function start() {
    if (busy) return
    lock(true)
    try {
      const result = await send({ kind: 'queue.hold', ...target, held: true, revision: turn.revision })
      edit({ revision: result.revision!, text: turn.text, files, required: turn.required })
    } catch (error) {
      toast(message(error))
    } finally {
      lock(false)
    }
  }
  async function done(cancel: boolean) {
    if (busy || !draft) return
    if (cancel && conflict) {
      edit()
      return
    }
    lock(true)
    try {
      if (cancel) await send({ kind: 'queue.hold', ...target, revision: draft.revision, held: false })
      else
        await send({
          kind: 'queue.edit',
          ...target,
          revision: draft.revision,
          text: draft.text,
          required: draft.required ?? null,
          files: draft.files.map((f) => f.id),
        })
      edit()
    } catch (error) {
      toast(message(error))
    } finally {
      lock(false)
    }
  }
  async function attach(list: File[]) {
    if (!draft || busy) return
    if (list.length + draft.files.length > 24) return toast(tr('一条消息最多添加 24 个文件'))
    lock(true)
    try {
      for (const file of list) {
        const uploaded = await client.upload(file.name, file)
        const current = ref.current
        if (current && !current.files.some((f) => f.id === uploaded.id))
          edit({ ...current, files: [...current.files, uploaded] })
      }
    } catch (e) {
      toast(message(e))
    } finally {
      lock(false)
    }
  }
  if (draft && canEdit)
    return (
      <div className="queue-edit">
        <div className="queue-row">
          <input
            type="file"
            ref={file}
            hidden
            multiple
            aria-label={tr('追加队列附件')}
            onChange={(e) => {
              void attach(Array.from(e.target.files ?? []))
              e.target.value = ''
            }}
          />
          <IconButton
            disabled={busy || conflict}
            label={tr('添加队列附件')}
            onClick={() => file.current?.click()}
          >
            <Plus />
          </IconButton>
          <textarea
            aria-label={tr('编辑队列消息')}
            value={draft.text}
            rows={2}
            autoFocus
            onChange={(e) => edit({ ...draft, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return
              if (e.key === 'Escape') {
                e.preventDefault()
                void done(true)
              }
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void done(false)
              }
            }}
          />
          <IconButton
            label={tr('保存修改')}
            disabled={busy || conflict || (!draft.text.trim() && !draft.files.length)}
            onClick={() => void done(false)}
          >
            <SendHorizontal />
          </IconButton>
          <IconButton label={tr('取消编辑')} disabled={busy} onClick={() => void done(true)}>
            <X />
          </IconButton>
        </div>
        <div className="queue-files">
          {draft.files.map((f) => (
            <button
              key={f.id}
              disabled={busy}
              className="pill"
              aria-label={tr('移除 {0}', f.name)}
              onClick={() => edit({ ...draft, files: draft.files.filter((x) => x.id !== f.id) })}
            >
              <Paperclip />
              <span className="ellipsis">{f.name}</span>
              <X />
            </button>
          ))}
        </div>
        <Requirement value={draft.required} onChange={(required) => edit({ ...draft, required })} />
        <small className={conflict ? 'error' : 'muted'}>
          {conflict
            ? tr('其他设备已修改这条消息。请复制需要保留的内容，再取消编辑。')
            : tr('编辑期间暂停这条消息的自动发送。')}
        </small>
      </div>
    )
  return (
    <div className="queue-row">
      {turn.held ? <Pause /> : <Clock3 />}
      <span className="ellipsis" title={turn.text}>
        {turn.held
          ? tr('已暂存 · 等你发送 · ')
          : item?.task.paused
            ? tr('暂停中 · ')
            : tr('下一轮发送 · ')}
        {turn.required && targetLabel(turn.required) + ' · '}
        {turn.text || files[0]?.name || tr('文件')}
      </span>
      {!!files.length && (
        <small title={files.map((f) => f.name).join(tr('、'))}>{tr('{0} 个附件', files.length)}</small>
      )}
      {owner && (
        <IconButton label={tr('运行记录')} onClick={() => modal('trace', turn.id)}>
          <Activity />
        </IconButton>
      )}
      {canEdit && (
        <>
          <IconButton
            label={turn.held ? tr('继续编辑') : tr('编辑队列消息')}
            disabled={busy}
            onClick={() => void start()}
          >
            <Pencil />
          </IconButton>
          {turn.held ? (
            <IconButton
              label={tr('结束编辑并保留原文')}
              onClick={() =>
                act({ kind: 'queue.hold', ...target, revision: turn.revision, held: false })
              }
            >
              <CheckMark />
            </IconButton>
          ) : (
            <>
              {!item?.task.active && (
                <IconButton
                  label={tr('立即发送')}
                  onClick={() => act({ kind: 'queue.send', ...target, revision: turn.revision })}
                >
                  <Play />
                </IconButton>
              )}
              <IconButton
                label={tr('移出队列')}
                onClick={() => act({ kind: 'queue.remove', ...target, revision: turn.revision })}
              >
                <X />
              </IconButton>
            </>
          )}
        </>
      )}
    </div>
  )
}
