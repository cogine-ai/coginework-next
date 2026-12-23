import { targetLabel } from './i18n/labels.ts'
import { tr } from './i18n/workspace.ts'
import { originalCandidate } from '../src/protocol/text-file.ts'
import { BookMarked, FileCheck2, FolderOpen, Blocks, X, FileSearch } from 'lucide-react'
import { client } from './state/session.ts'
import { Pasted } from './Pasted.tsx'
import { useDesk } from './context.ts'
import type { ComposerDraft } from './state/composer.ts'
import { FileIcon, IconButton } from './ui.tsx'

export function DraftAttachments({ editor }: { editor: ComposerDraft }) {
  const { home, tool } = useDesk()
  const { draft, method, skill, fixed, field, pin, update, revising, revise, target } = editor
  return (
    <div className="attachments">
      {draft.review && (
        <span className="chip">
          <FileSearch />
          {tr('独立复核')}
          <IconButton label={tr('取消独立复核')} onClick={() => update({ review: undefined })}>
            <X />
          </IconButton>
        </span>
      )}
      {target !== undefined && (
        <span className="chip">
          <FileCheck2 />
          {target ? targetLabel(target) : tr('取消本轮文件要求')}
          <IconButton
            label={
              target === null
                ? tr('恢复原交付要求')
                : draft.required && revising
                  ? tr('撤回交付变更')
                  : tr('取消指定交付')
            }
            onClick={() => {
              if (draft.required) update({ required: undefined })
              else if (revising) revise({ ...revising, clearTarget: target !== null })
            }}
          >
            <X />
          </IconButton>
        </span>
      )}
      {draft.roots.map((id) => (
        <span className="chip" key={id}>
          <FolderOpen />
          {home.roots.find((r) => r.id === id)?.name}
          <IconButton
            label={tr('移除目录')}
            onClick={() => update({ roots: draft.roots.filter((r) => r !== id) })}
          >
            <X />
          </IconButton>
        </span>
      ))}
      {draft.skill && (
        <span className="chip">
          <Blocks />
          {skill?.name ?? tr('不可用技能')}
          <IconButton label={tr('移除技能')} onClick={() => update({ skill: undefined })}>
            <X />
          </IconButton>
        </span>
      )}
      {draft.methodId && (
        <span className="chip">
          <BookMarked />
          {method?.name ?? tr('不可用方法')}
          {draft.methodRevision !== undefined && tr(' · 第 {0} 版', draft.methodRevision)}
          <IconButton label={tr('移除方法')} onClick={() => update({ methodId: undefined })}>
            <X />
          </IconButton>
        </span>
      )}
      {draft.pastes?.map((paste) => {
        const others = draft.pastes!.filter((p) => p !== paste)
        return (
          <Pasted
            key={paste.name}
            item={paste}
            remaining={64000 - draft.text.length}
            remove={() => update({ pastes: others })}
            insert={() => {
              const at = field.current?.selectionStart ?? draft.text.length
              const text = paste.text.replace(/\r\n?/g, '\n')
              update({
                pastes: others,
                text: draft.text.slice(0, at) + text + draft.text.slice(at),
              })
              requestAnimationFrame(() => {
                field.current?.focus()
                field.current?.setSelectionRange(at + text.length, at + text.length)
              })
            }}
          />
        )
      })}
      {draft.files.map((f) => (
        <span key={f.id} className="chip">
          <button
            className="file-link"
            onClick={() => tool({ type: 'resource', resource: f })}
            title={f.path ?? f.name}
          >
            {f.mime.startsWith('image/') ? (
              <img src={client.asset(f.id, true)} alt="" />
            ) : (
              <FileIcon file={f} />
            )}
            <span className="ellipsis">
              {f.rootId
                ? (home.roots.find((r) => r.id === f.rootId)?.name ?? tr('原目录')) + ' / ' + f.path
                : f.name}
              {fixed.includes(f.id) && tr(' · 已固定')}
            </span>
          </button>
          {!revising && originalCandidate(f) && (
            <button
              type="button"
              className="original-switch"
              aria-pressed={draft.originalId === f.id}
              aria-label={tr('应用到原件 {0}', f.name)}
              title={tr('生成同名改稿，审阅后再写回')}
              onClick={() => update({ originalId: draft.originalId === f.id ? undefined : f.id })}
            >
              {draft.originalId === f.id ? tr('待审写回') : tr('改原件')}
            </button>
          )}
          <IconButton
            label={tr('移除 {0}', f.name)}
            onClick={() => {
              pin(fixed.filter((id) => id !== f.id))
              update({
                originalId: draft.originalId === f.id ? undefined : draft.originalId,
                files: draft.files.filter((r) => r.id !== f.id),
              })
            }}
          >
            <X />
          </IconButton>
        </span>
      ))}
    </div>
  )
}
