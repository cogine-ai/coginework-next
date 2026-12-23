import { tr } from '../i18n/workspace.ts'
import { recipeProblem } from '../../src/protocol/analysis.ts'
import { useRef, useState } from 'react'
import { type Action, envelope } from '../../src/protocol/envelope.ts'
import { checkSource, type Review } from '../SourceReview.tsx'
import { useDesk } from '../context.ts'
import { attachmentCount } from './paste.ts'
import { client, message } from './session.ts'
import { emptyDraft, isBlank } from './drafts.ts'
import { useWindowLink, usedWindow } from './window.ts'
import { useOutbox } from './outbox.ts'
import type { ComposerDraft } from './composer.ts'

export function useSubmission(editor: ComposerDraft, selecting: boolean) {
  const linked = useWindowLink()
  const { home, online, nav, session, agent, owner, toast } = useDesk()
  const {
    draft,
    task,
    active,
    model,
    method,
    skill,
    local,
    direct,
    storage,
    notice,
    focused,
    current,
    setDraft,
    pin,
    revise,
    revising,
    checking,
    markChecking,
    uploading,
    ime,
    fixed,
    replace,
  } = editor
  const [review, reviewSource] = useState<Review>()
  const engaged = useRef(false)
  const { pending, sending, deliver } = useOutbox({
    storage,
    online,
    notice,
    accepted(out, receipt) {
      if ('windowId' in out.cmd.action && out.cmd.action.windowId) usedWindow(out.cmd.action.windowId)
      session.refresh()
      if (!focused.current) return
      notice('')
      if (out.cmd.action.kind === 'task.start' && receipt.taskId && !session.get().selected) {
        if (isBlank(current.current)) nav(receipt.taskId)
        else toast(tr('任务已发送，新输入已保留在草稿中'))
      }
      if (out.cmd.action.kind === 'run.revise') revise(undefined)
    },
    restore(out) {
      if (!focused.current || !isBlank(current.current)) return false
      if (!storage.update(out.draft)) return false
      current.current = out.draft
      setDraft(out.draft)
      notice('')
      pin([])
      revise(undefined)
      return true
    },
  })
  const canRevise =
    !!active &&
    active.status === 'running' &&
    active.review?.status !== 'checking' &&
    !draft.review &&
    (!draft.files.some((f) => f.mime.startsWith('image/')) ||
      home.models.find((m) => m.id === active.model)?.vision === true) &&
    !draft.methodId &&
    !draft.skill &&
    active.model !== 'workbench'
  const stale =
    !!revising &&
    (!canRevise ||
      active.id !== revising.turnId ||
      active.attempt !== revising.attempt ||
      active.revision !== revising.revision)
  const incompatible =
    draft.review && (local || direct)
      ? tr('独立复核需要对话模型，请切换模型或取消复核。')
      : draft.skill && !skill
        ? tr('所选技能已变更或停用，请移除后重新选择。')
        : draft.skill && local
          ? tr('技能需要对话模型，请选择一个模型。')
          : draft.methodId && (!method?.enabled || method.agentId !== agent.id)
            ? tr('所选方法已停用或不可用，请先移除。')
            : draft.methodRevision !== undefined && draft.methodRevision !== method?.revision
              ? tr('已选方法有新版本，请重新选择后发送。')
              : method?.recipe
                ? attachmentCount(draft) || draft.text.trim()
                  ? recipeProblem(
                      draft.text,
                      [...draft.files, ...(draft.pastes ?? [])].map((f) => f.name),
                      local,
                      draft.required,
                    )
                  : ''
                : local && method && !method.shortcut
                  ? tr('此方法需要模型，请切换模型或移除方法。')
                  : ''
  const ready =
    !stale &&
    !selecting &&
    !checking &&
    !review &&
    !incompatible &&
    (!!model || direct) &&
    online &&
    !uploading &&
    !sending &&
    (!!draft.text.trim() ||
      attachmentCount(draft) > 0 ||
      (!!revising && (editor.target ?? undefined) !== active?.required))
  async function submit() {
    if (!ready || engaged.current || ime.current || current.current !== draft) return
    if (draft.text.trim().length > 64000)
      return notice(tr('消息超过 64,000 个字符，请拆分或保存成文件。'))
    if (attachmentCount(draft) > 24 || draft.roots.length > 10)
      return notice(tr('每条消息最多添加 24 个文件和 10 个工作目录。'))
    // Only preflight an explicit new send. A retry must keep the original immutable IDs.
    const sources = owner ? draft.files.filter((f) => f.rootId && f.path && !fixed.includes(f.id)) : []
    if (sources.length) {
      engaged.current = true
      markChecking(true)
      try {
        for (const f of sources) {
          const problem = await checkSource(f)
          if (!focused.current || current.current !== draft || ime.current) return
          if (problem) {
            reviewSource(problem)
            return
          }
        }
      } catch (e) {
        notice(message(e))
        return
      } finally {
        engaged.current = false
        markChecking(false)
      }
    }
    const attachments = [...draft.files]
    if (draft.pastes?.length) {
      engaged.current = true
      markChecking(true)
      try {
        for (const paste of draft.pastes) {
          attachments.push(
            await client.upload(
              paste.name,
              new Blob([paste.text], { type: 'text/plain;charset=utf-8' }),
            ),
          )
          if (!focused.current || current.current !== draft || ime.current) {
            if (focused.current) notice(tr('草稿已经修改，请核对后重新发送。'))
            return
          }
        }
      } catch (e) {
        notice(message(e))
        return
      } finally {
        engaged.current = false
        markChecking(false)
      }
    }
    const content = {
      windowId: owner && !revising && linked?.armed === (task?.id ?? 'new') ? linked?.lease : undefined,
      text: draft.text.trim(),
      originalId:
        !revising && attachments.some((f) => f.id === draft.originalId) ? draft.originalId : undefined,
      review: draft.review,
      required: draft.required,
      model: draft.model,
      files: [...new Set(attachments.map((f) => f.id))],
      methodId: draft.methodId,
      methodRevision: draft.methodRevision ?? method?.revision,
      skill: draft.skill,
      think: draft.think,
    }
    let action: Action
    if (revising) {
      if (!canRevise || !task) return notice(tr('原运行已结束或无法改口，请改为发送新消息。'))
      const { clearTarget, ...run } = revising
      action = {
        kind: 'run.revise',
        required: content.required ?? (clearTarget ? null : undefined),
        text: content.text,
        files: content.files,
        taskId: task.id,
        ...run,
      }
    } else if (task) action = { kind: 'task.send', taskId: task.id, ...content, whenBusy: 'queue' }
    else action = { kind: 'task.start', agentId: agent.id, roots: draft.roots, ...content }
    const out = {
      cmd: envelope(home, action),
      draft: draft.pastes?.length ? { ...draft, files: attachments, pastes: undefined } : draft,
      time: Date.now(),
    }
    if (!storage.reserve(out)) return notice(tr('无法保存待发消息，请先清理本机存储空间。'))
    pin([])
    replace({ ...emptyDraft(draft.model), think: draft.think })
    void deliver(out)
  }
  return {
    pending,
    sending,
    deliver,
    review,
    reviewSource,
    engaged,
    submit,
    ready,
    incompatible,
    canRevise,
    stale,
  }
}
export type Submission = ReturnType<typeof useSubmission>
