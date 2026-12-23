import { modelName, modelProvider } from './i18n/labels.ts'
import { tr } from './i18n/conversation.ts'
import { useRef, useState } from 'react'
import { Paperclip, Plus, X } from 'lucide-react'
import { envelope, type Command } from '../src/protocol/envelope.ts'
import type { Turn, Resource } from '../src/protocol/views.ts'
import { Requirement } from './Requirement.tsx'
import { correctionText } from '../src/protocol/revisions.ts'
import { useDesk } from './context.ts'
import { client, message } from './state/session.ts'
import { Dialog } from './ui.tsx'

// Mount at the selected exchange, even when it's on an older, lazily fetched page.
export function EditPrompt({
  turn,
  files,
  close,
}: {
  turn: Turn
  files: Resource[]
  close: () => void
}) {
  const { home, item, nav, session } = useDesk()
  const [text, change] = useState(() => [turn.text, correctionText(turn)].filter(Boolean).join('\n\n'))
  const [refs, attach] = useState(files)
  const [required, requireOutput] = useState(turn.required)
  const [review, setReview] = useState(!!turn.review)
  const [model, choose] = useState(home.models.some((m) => m.id === turn.model) ? turn.model : '')
  const method = home.methods.find(
    (m) => m.id === turn.method?.id && m.enabled && m.agentId === item?.task.agentId,
  )
  const skill = home.extensions.find(
    (s) =>
      s.source === 'skill' &&
      s.available &&
      s.id === turn.skill?.id &&
      s.version === turn.skill?.version,
  )
  const [useSkill, applySkill] = useState(!!skill)
  const [expected, reuse] = useState(
    method?.revision === turn.method?.revision ? method?.revision : undefined,
  )
  const useMethod = !!method && method.revision === expected
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const retry = useRef<Command | undefined>(undefined)
  async function submit() {
    if (busy || !model) return
    lock(true)
    warn('')
    try {
      const cmd = envelope(home, {
        kind: 'task.rerun',
        taskId: turn.taskId,
        turnId: turn.id,
        text,
        required,
        review,
        files: refs.map((r) => r.id),
        model,
        skill: useSkill && skill?.version ? { id: skill.id, version: skill.version } : undefined,
        methodId: useMethod ? method?.id : undefined,
        methodRevision: useMethod ? expected : undefined,
        think: model === turn.model && turn.think,
      })
      if (!retry.current || JSON.stringify(cmd.action) !== JSON.stringify(retry.current.action))
        retry.current = cmd
      const receipt = await client.dispatch(retry.current)
      session.refresh()
      nav(receipt.taskId, item?.task.agentId)
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  async function upload(files: File[]) {
    if (refs.length + files.length > 24) return warn(tr('一条消息最多 24 个附件'))
    lock(true)
    warn('')
    try {
      for (const f of files) {
        const ref = await client.upload(f.name, f)
        attach((prev) => (prev.some((r) => r.id === ref.id) ? prev : [...prev, ref]))
      }
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  return (
    <Dialog title={tr('编辑并重新运行')} close={close}>
      <div className="dialog-body">
        <p className="muted">{tr('从这条消息之前创建独立分支。原对话和成果会留在原任务里。')}</p>
        <label className="field">
          {tr('新的工作要求')}
          <textarea
            autoFocus
            rows={5}
            maxLength={64000}
            value={text}
            onChange={(e) => change(e.target.value)}
          />
        </label>
        {!!refs.length && (
          <div className="queue-files">
            {refs.map((r, index) => (
              <button
                className="pill"
                title={r.path ?? r.name}
                key={r.id}
                aria-label={tr('移除 {0}', r.name)}
                onClick={() => attach(refs.filter((i) => i.id !== r.id))}
              >
                <Paperclip />
                <span className="ellipsis">{r.name}</span>
                {refs.some((f) => f.id !== r.id && f.name === r.name) && (
                  <small>
                    {index + 1} · {r.hash.slice(0, 6)}
                  </small>
                )}
                <X />
              </button>
            ))}
          </div>
        )}
        <input
          hidden
          type="file"
          multiple
          aria-label={tr('重跑附件')}
          ref={file}
          onChange={(e) => {
            void upload(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        <div className="line">
          <button className="secondary" onClick={() => file.current?.click()} disabled={busy}>
            <Plus />
            {tr('添加附件')}
          </button>
          <span className="push" />
          <select
            aria-label={tr('重跑模型')}
            className="rerun-model"
            value={model}
            onChange={(e) => choose(e.target.value)}
          >
            {!model && <option value="">{tr('原模型不可用，请选择')}</option>}
            {home.models.map((m) => (
              <option key={m.id} value={m.id}>
                {modelProvider(m)} · {modelName(m)}
              </option>
            ))}
          </select>
        </div>
        <Requirement value={required} onChange={requireOutput} />
        <label className="toggle">
          <input
            type="checkbox"
            checked={review}
            disabled={!review && model === 'workbench'}
            onChange={(e) => setReview(e.target.checked)}
          />
          {tr('独立复核原件（额外调用一次模型）')}
        </label>
        {skill ? (
          <label className="toggle">
            <input type="checkbox" checked={useSkill} onChange={(e) => applySkill(e.target.checked)} />
            {tr('使用技能「{0}」', skill.name)}
          </label>
        ) : turn.skill ? (
          <p className="muted">{tr('原技能版本不可用，这次将不使用它。')}</p>
        ) : null}
        {method ? (
          <label className="toggle">
            <input
              type="checkbox"
              checked={useMethod}
              onChange={(e) => reuse(e.target.checked ? method.revision : undefined)}
            />
            {tr('使用方法「{0}」第 {1} 版', method.name, method.revision)}
          </label>
        ) : turn.method ? (
          <p className="muted">{tr('原方法已停用或移除，这次将不使用它。')}</p>
        ) : null}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="actions">
          <button className="quiet" onClick={close}>
            {tr('取消')}
          </button>
          <button
            className="primary"
            disabled={busy || !model || (!text.trim() && !refs.length)}
            onClick={() => void submit()}
          >
            {tr('在新分支运行')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
