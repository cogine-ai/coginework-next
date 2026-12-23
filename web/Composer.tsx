import { describe } from './i18n/tables.ts'
import { methodTemplate, targetLabel } from './i18n/labels.ts'
import { tr } from './i18n/workspace.ts'
import { returnedReplies, discardReply, type Returned } from './state/replies.ts'
import { lazy, useState, useEffect } from 'react'
import { FileCheck2, Lightbulb, ChevronRight, FileUp, RotateCw, Undo2 } from 'lucide-react'
import { targets } from '../src/protocol/delivery.ts'
import { useCompletions } from './CompletionList.tsx'
import { useComposerDraft } from './state/composer.ts'
import { useSubmission } from './state/submission.ts'
import { isBlank } from './state/drafts.ts'
import { attachmentCount } from './state/paste.ts'
import { ComposerTools } from './ComposerTools.tsx'
import { DraftAttachments } from './DraftAttachments.tsx'
import { Examples } from './Examples.tsx'
import { Mark, Spinner, Dialog } from './ui.tsx'
import { Deferred } from './Deferred.tsx'
import { Directories } from './Directories.tsx'
import { SourceReview } from './SourceReview.tsx'
import { Incoming } from './sharing/Incoming.tsx'
import { BrowserClip } from './BrowserClip.tsx'
import { useDesk } from './context.ts'

const References = lazy(() => import('./References.tsx'))
export function Composer({ sourcesOpen }: { sourcesOpen: boolean }) {
  const { home, online, mobile, owner, tool, modal, toast, item } = useDesk()
  const editor = useComposerDraft()
  const {
    draft,
    task,
    active,
    model,
    method,
    direct,
    local,
    storage,
    current,
    focused,
    ime,
    update,
    notice,
    problem,
    setDraft,
    field,
    attach,
    add,
    choose,
    paste,
    uploading,
    checking,
    revising,
    revise,
    pin,
    fixed,
  } = editor
  const [folder, directory] = useState(false)
  const [choosingTarget, chooseTarget] = useState(false)
  const [drag, setDrag] = useState(false)
  const choices = useCompletions({
    field,
    current,
    update,
    notice,
    browse: () => directory(true),
    disabled: !!revising || checking || uploading,
  })
  const submission = useSubmission(editor, choices.loading)
  const { engaged, review, reviewSource, submit, incompatible, pending, sending, deliver, stale } =
    submission
  const [unsent, keep] = useState<Returned[]>([])
  const latest = unsent.at(-1)
  useEffect(() => {
    if (!item?.task.id) return
    const results = returnedReplies(sessionStorage, home, item.task.id, item.turns)
    keep((old) => (!old.length && !results.length ? old : results))
  }, [home, item])
  function recover(answer: Returned, append: boolean) {
    if (!task || engaged.current || revising) return
    if (append) {
      const original = current.current
      const text = [original.text, answer.text].filter(Boolean).join('\n')
      if (text.length > 64000) {
        notice(tr('合并后超过 64000 字，请先缩短草稿。'))
        return
      }
      const next = { ...original, text }
      if (!storage.update(next)) {
        notice(tr('草稿暂时无法保存，已保留未发送的回答。'))
        return
      }
      current.current = next
      setDraft(next)
      field.current?.focus()
    }
    discardReply(sessionStorage, home, task.id, answer.id)
    keep((rows) => rows.filter((v) => v.id !== answer.id))
  }
  const placeholder = revising
    ? tr('这一次，改成怎么做？')
    : active
      ? tr('补充下一条消息…')
      : method?.recipe
        ? tr('添加一份新表，留空直接复算…')
        : local && method?.shortcut
          ? methodTemplate(method.shortcut).hint
          : task
            ? tr('继续这项工作…')
            : local
              ? tr('添加文件，或选择下方示例开始…')
              : tr('描述想完成的工作，或把文件拖到这里…')
  return (
    <div className={task ? 'composer-dock' : 'launch'}>
      <div className="composer-wrap">
        {sourcesOpen && (
          <Deferred close={() => modal()}>
            <References
              attach={(file) => {
                if (attachmentCount(current.current) >= 24) {
                  toast(tr('一条消息最多附加 24 份资料'))
                  return
                }
                attach([file])
                if (mobile) tool(undefined)
                modal()
                field.current?.focus()
              }}
            />
          </Deferred>
        )}
        {choosingTarget && (
          <Dialog title={tr('指定交付文件')} close={() => chooseTarget(false)}>
            <div className="dialog-body">
              <p className="muted">
                {revising
                  ? tr('应用改口后，按新要求核对本轮生成的文件。之前的版本会保留。')
                  : tr(
                      '只对本次发送生效。助手会检查新生成的文件。缺少指定原件时，工作会标记为未完成。',
                    )}
              </p>
              {targets.map((key) => (
                <button
                  key={key}
                  className="pick-row"
                  aria-pressed={editor.target === key}
                  onClick={() => {
                    update({ required: key })
                    chooseTarget(false)
                  }}
                >
                  <FileCheck2 />
                  <span>
                    {targetLabel(key)}
                    <small>
                      {
                        {
                          file: tr('任意可下载原件'),
                          workbook: tr('汇总与可复算明细 · XLSX'),
                          document: tr('笔记、报告或文本源文件'),
                          word: tr('排版好的文档 · DOCX'),
                          presentation: tr('分节幻灯片和表格 · PPTX'),
                          pdf: tr('填写原表单，保留可编辑字段'),
                          design: tr('可修改文字和图层的海报'),
                          cut: tr('可重开、替换素材的短片'),
                        }[key]
                      }
                    </small>
                  </span>
                </button>
              ))}
            </div>
          </Dialog>
        )}
        {!window.cogine && isSecureContext && !!navigator.serviceWorker && (
          <Incoming
            append={(item, refs) => {
              if (!focused.current || uploading || engaged.current)
                throw Error(tr('输入框忙，请稍后重试。'))
              const original = current.current
              if (original.shared?.includes(item.id)) return
              const text = [original.text, item.text].filter(Boolean).join('\n')
              const files = [...new Map([...original.files, ...refs].map((r) => [r.id, r])).values()]
              if (text.length > 64000 || files.length + (original.pastes?.length ?? 0) > 24)
                throw Error(tr('加入后会超过 24 个文件或 64000 字，请换一个草稿。'))
              const next = {
                ...original,
                text,
                files,
                shared: [...(original.shared ?? []), item.id].slice(-32),
              }
              if (!storage.update(next)) throw Error(tr('本页存储空间不足，草稿暂时无法保存。'))
              current.current = next
              setDraft(next)
            }}
          />
        )}
        {task && latest && !revising && (
          <section className="returned-reply" aria-label={tr('未发送的回答')}>
            <strong>
              {tr('问题已关闭 · 回答未发送{0}', unsent.length > 1 ? tr('（{0}）', unsent.length) : '')}
            </strong>
            <p>{latest.text}</p>
            <div className="actions">
              <button className="quiet" disabled={!!sending} onClick={() => recover(latest, false)}>
                {tr('丢弃回答')}
              </button>
              <button className="secondary" disabled={!!sending} onClick={() => recover(latest, true)}>
                {draft.text ? tr('追加到草稿') : tr('放回输入框')}
              </button>
            </div>
          </section>
        )}
        {owner && <BrowserClip attach={(file) => editor.receive([file])} />}
        {!task && (
          <div className="launch-title">
            <Mark />
            <h1>{tr('今天想完成什么？')}</h1>
          </div>
        )}
        {pending.map((p) => (
          <div className="outgoing" key={p.cmd.commandId}>
            <span className="ellipsis">{p.draft.text || p.draft.files[0]?.name}</span>
            {sending === p.cmd.commandId ? (
              <Spinner />
            ) : (
              <>
                <button onClick={() => void deliver(p)} disabled={!!sending || !online}>
                  <RotateCw />
                  {tr('重试原消息')}
                </button>
                <button
                  disabled={!isBlank(draft) || !!sending || !online}
                  onClick={() => void deliver(p, true)}
                >
                  <Undo2 />
                  {tr('恢复草稿')}
                </button>
              </>
            )}
          </div>
        ))}
        {stale && (
          <div role="alert" className="composer-error">
            {tr('原运行已变化，草稿保留。')}
            <button onClick={() => revise(undefined)}>{tr('改为新消息')}</button>
          </div>
        )}
        {(problem || !model || incompatible) && (
          <p role="alert" className="composer-error">
            {problem || incompatible || tr('已选模型不可用，请重新选择。')}
          </p>
        )}
        <div
          className={'composer ' + (drag ? 'drag' : '')}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault()
              setDrag(true)
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDrag(false)
            void add([...e.dataTransfer.files])
          }}
        >
          {drag && (
            <div className="drop">
              <FileUp />
              {tr('松开以添加文件')}
            </div>
          )}
          {!!(
            attachmentCount(draft) ||
            draft.roots.length ||
            draft.methodId ||
            draft.review ||
            draft.skill ||
            editor.target !== undefined
          ) && <DraftAttachments editor={editor} />}
          {method?.recipe && (
            <div className="draft-recipe">
              {direct ? tr('本机复算') : tr('按新要求调整')} · {describe(method.recipe)}
              {!method.recipe.filters?.length && tr(' · 包括全部记录')}
            </div>
          )}
          {choices.menu}
          <textarea
            ref={field}
            {...choices.input}
            aria-label={tr('工作要求')}
            rows={1}
            value={draft.text}
            placeholder={placeholder}
            onChange={(e) => {
              update({ text: e.target.value })
              if (!ime.current) choices.change(e.currentTarget)
            }}
            onCompositionStart={() => {
              ime.current = true
              choices.close()
            }}
            onCompositionEnd={(e) => {
              ime.current = false
              choices.change(e.currentTarget)
            }}
            onPaste={paste}
            onKeyDown={(e) => {
              if (!ime.current && choices.key(e)) return
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !ime.current &&
                e.keyCode !== 229 &&
                (!mobile || e.metaKey || e.ctrlKey)
              ) {
                e.preventDefault()
                submit()
              }
            }}
          />
          <ComposerTools
            editor={editor}
            submission={submission}
            directory={directory}
            chooseTarget={chooseTarget}
          />
        </div>
        {!task &&
          (isBlank(draft) ? (
            <Examples choose={choose} disabled={uploading || !online} />
          ) : (
            <div className="composer-hint">
              <Lightbulb />
              {direct && !local
                ? tr('本次使用本地工具，下次继续使用所选模型。')
                : local
                  ? tr('当前使用本地工具。选择模型后可以自由提问。')
                  : tr('按 Enter 发送，Shift + Enter 换行。')}
            </div>
          ))}
        {!task && home.canConfigureModels && home.models.length === 1 && (
          <div className="model-intro">
            <span>{tr('自由提问或使用智能助手')}</span>
            <button className="quiet" onClick={() => modal('models')}>
              {tr('连接模型')}
              <ChevronRight />
            </button>
          </div>
        )}
        {review && (
          <SourceReview
            review={review}
            close={() => reviewSource(undefined)}
            choose={(ref) => {
              if (ref.id === review.original.id) pin([...fixed, ref.id])
              const files = current.current.files.map((f) => (f.id === review.original.id ? ref : f))
              update({
                originalId:
                  current.current.originalId === review.original.id
                    ? ref.id
                    : current.current.originalId,
                files: [...new Map(files.map((f) => [f.id, f])).values()],
              })
              reviewSource(undefined)
            }}
          />
        )}
        {folder && (
          <Directories
            roots={draft.roots}
            close={() => directory(false)}
            change={(roots) => update({ roots })}
            select={(ref) => attach([ref])}
          />
        )}
      </div>
    </div>
  )
}
