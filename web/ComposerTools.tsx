import { describe } from './i18n/tables.ts'
import { modelName, modelProvider, methodTemplate, targetLabel } from './i18n/labels.ts'
import { tr } from './i18n/workspace.ts'
import {
  ArrowUp,
  CornerDownRight,
  Camera,
  FolderOpen,
  UsersRound,
  Monitor,
  Plus,
  BookMarked,
  Blocks,
  Square,
  Layers3,
  Brain,
  ChevronDown,
  SlidersHorizontal,
  Clapperboard,
  FileCheck2,
  FileSearch,
  Link2,
} from 'lucide-react'
import { envelope } from '../src/protocol/envelope.ts'
import { useDesk } from './context.ts'
import { Menu, IconButton, SelectLine, Spinner } from './ui.tsx'
import type { ComposerDraft } from './state/composer.ts'
import type { Submission } from './state/submission.ts'
import { client, message } from './state/session.ts'
import { connectDesktop } from './state/window.ts'
import { attachmentCount } from './state/paste.ts'

export function ComposerTools({
  editor,
  submission,
  directory,
  chooseTarget,
}: {
  editor: ComposerDraft
  submission: Submission
  directory: (value: boolean) => void
  chooseTarget: (value: boolean) => void
}) {
  const { mobile, owner, session, agent, home, modal } = useDesk()
  const {
    draft,
    task,
    active,
    model,
    skills,
    local,
    fileInput,
    update,
    notice,
    checking,
    add,
    uploading,
    revising,
    revise,
  } = editor
  const { canRevise, ready, submit } = submission
  const teamwork = tr('请委派只读助手并行查证，收集原件后汇总结论。\n')
  const canUse = home.methods.filter((m) => m.agentId === agent.id && m.enabled)
  return (
    <div className="composer-tools">
      <input
        hidden
        ref={fileInput}
        type="file"
        multiple
        aria-label={tr('添加文件')}
        onChange={(e) => void add(Array.from(e.target.files ?? []))}
      />
      <IconButton
        className="add-file"
        label={tr('上传文件')}
        onClick={() => fileInput.current?.click()}
        disabled={uploading}
      >
        {uploading ? <Spinner /> : <Plus />}
      </IconButton>
      {mobile && !owner && (
        <IconButton
          label={tr('拍照添加')}
          disabled={uploading}
          onClick={() => {
            const picker = document.createElement('input')
            picker.type = 'file'
            picker.accept = 'image/jpeg,image/png,image/webp'
            picker.setAttribute('capture', 'environment')
            picker.onchange = () => void add(Array.from(picker.files ?? []))
            picker.click()
          }}
        >
          <Camera />
        </IconButton>
      )}
      {owner && (
        <button
          className="quiet tool-btn"
          onClick={() => directory(true)}
          title={tr('选择工作目录')}
          aria-label={tr('工作目录')}
        >
          <FolderOpen />
          <span>{tr('工作目录{0}', task?.roots.length ? ' · ' + task.roots.length : '')}</span>
        </button>
      )}
      <Menu
        className="quiet tool-btn"
        label={tr('使用方法')}
        side="top"
        items={[
          ...canUse.map((m) => ({
            label: m.name,
            checked: m.id === draft.methodId,
            icon: <BookMarked />,
            detail: m.recipe
              ? tr('本机复算 · {0}', describe(m.recipe))
              : local && m.shortcut
                ? methodTemplate(m.shortcut).hint
                : m.description,
            action: () => update({ methodId: m.id, skill: undefined }),
          })),
          {
            label: tr('外部事项'),
            icon: <Link2 />,
            detail: owner ? tr('核对 GitHub 链接或复用副本') : tr('复用主机已核对的资料'),
            action: () => modal('sources'),
          },
          {
            label: tr('并行查证'),
            icon: <UsersRound />,
            checked: draft.text.startsWith(teamwork),
            disabled: local || !!revising || task?.parent?.mode === 'delegate',
            detail: local ? tr('需选择对话模型') : tr('把独立问题交给最多四位助手，增加模型调用'),
            action: () =>
              update({
                text: draft.text.startsWith(teamwork)
                  ? draft.text.slice(teamwork.length)
                  : teamwork + draft.text,
              }),
          },
          {
            label: tr('独立复核'),
            icon: <FileSearch />,
            checked: draft.review,
            disabled: !!revising || (local && !draft.review),
            detail: local ? tr('需选择对话模型') : tr('仅本轮 · 另请模型查原件、找反例，增加一次调用'),
            action: () => update({ review: !draft.review }),
          },
          {
            label: tr('指定交付文件'),
            icon: <FileCheck2 />,
            detail: editor.target ? targetLabel(editor.target) : tr('工作簿、文档或可编辑工程'),
            action: () => chooseTarget(true),
          },
          {
            label: tr('制作短片'),
            icon: <Clapperboard />,
            detail: tr('按顺序添加素材或重开工程包'),
            action: () => {
              update({
                methodId: undefined,
                skill: undefined,
                model: 'workbench',
                required: 'cut',
                text: /^\/(?:剪辑|cut)(?:\s|$)/.test(draft.text)
                  ? draft.text
                  : tr('/剪辑 {0}', draft.text),
              })
              if (!attachmentCount(draft)) fileInput.current?.click()
            },
          },
          ...(owner && window.cogine?.selectWindow
            ? [
                {
                  label: tr('连接桌面窗口'),
                  icon: <Monitor />,
                  detail: tr('选择一个窗口，核对后交给助手操作'),
                  action: () => void connectDesktop(notice).catch((e) => notice(message(e))),
                },
              ]
            : []),
          ...skills.map((s) => ({
            label: s.name,
            checked: s.id === draft.skill?.id && s.version === draft.skill?.version,
            icon: <Blocks />,
            detail: s.detail || tr('本机技能'),
            action: () => update({ methodId: undefined, skill: { id: s.id, version: s.version! } }),
          })),
          ...(owner
            ? [
                {
                  label: tr('管理方法'),
                  icon: <SlidersHorizontal />,
                  action: () => modal('methods'),
                },
                { label: tr('扩展与工具'), icon: <Blocks />, action: () => modal('extensions') },
              ]
            : !canUse.length
              ? [{ label: tr('暂无可用方法'), disabled: true, action: () => {} }]
              : []),
        ]}
      >
        <Layers3 />
        <span>{tr('方法')}</span>
        <ChevronDown size={12} />
      </Menu>
      <span className="push" />
      {!revising && model?.id.startsWith('ollama/qwen3') && (
        <IconButton
          label={tr('深度思考')}
          className={draft.think ? 'thinking' : ''}
          aria-pressed={draft.think}
          onClick={() => update({ think: !draft.think })}
        >
          <Brain />
        </IconButton>
      )}
      {active && canRevise ? (
        <SelectLine
          label={tr('发送方式')}
          value={revising ? 'patch' : 'queue'}
          onChange={(mode) =>
            revise(
              mode === 'patch'
                ? { turnId: active.id, revision: active.revision, attempt: active.attempt }
                : undefined,
            )
          }
          options={[
            { value: 'queue', label: tr('排队发送') },
            { value: 'patch', label: tr('本轮改口') },
          ]}
        >
          {revising ? tr('本轮改口') : tr('排队发送')}
        </SelectLine>
      ) : (
        <SelectLine
          label={tr('选择模型')}
          value={draft.model}
          onChange={(model) =>
            model === '__connect' ? modal('models') : update({ model, think: false })
          }
          options={[
            ...(!model ? [{ value: draft.model, label: tr('模型不可用') }] : []),
            ...home.models.map((m) => ({
              value: m.id,
              label: modelProvider(m) + ' · ' + modelName(m),
            })),
            ...(home.canConfigureModels ? [{ value: '__connect', label: tr('管理模型服务…') }] : []),
          ]}
        >
          <span className="ellipsis">{model ? modelName(model) : tr('选择模型')}</span>
        </SelectLine>
      )}
      {active && !revising && !draft.text.trim() && !attachmentCount(draft) ? (
        <IconButton
          label={tr('停止当前运行')}
          className="send-btn stop-btn"
          disabled={active.status === 'stopping'}
          onClick={async () => {
            try {
              await client.dispatch(
                envelope(home, {
                  kind: 'run.stop',
                  taskId: active.taskId,
                  turnId: active.id,
                  attempt: active.attempt,
                }),
              )
              session.refresh()
            } catch (e) {
              notice(message(e))
            }
          }}
        >
          <Square size={13} fill="currentColor" />
        </IconButton>
      ) : (
        <IconButton
          label={revising ? tr('应用改口') : active || task?.paused ? tr('加入队列') : tr('发送')}
          className="send-btn"
          disabled={!ready}
          onClick={submit}
        >
          {checking ? <Spinner /> : active && !revising ? <CornerDownRight /> : <ArrowUp />}
        </IconButton>
      )}
    </div>
  )
}
