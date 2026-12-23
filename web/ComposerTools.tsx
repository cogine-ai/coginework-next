import { describe } from '../src/protocol/analysis.ts'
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
import { deliverables } from '../src/protocol/delivery.ts'
import { templates } from '../src/protocol/shortcuts.ts'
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
  const teamwork = '请委派只读助手并行查证，收集原件后汇总结论。\n'
  const canUse = home.methods.filter((m) => m.agentId === agent.id && m.enabled)
  return (
    <div className="composer-tools">
      <input
        hidden
        ref={fileInput}
        type="file"
        multiple
        aria-label="添加文件"
        onChange={(e) => void add(Array.from(e.target.files ?? []))}
      />
      <IconButton
        className="add-file"
        label="上传文件"
        onClick={() => fileInput.current?.click()}
        disabled={uploading}
      >
        {uploading ? <Spinner /> : <Plus />}
      </IconButton>
      {mobile && !owner && (
        <IconButton
          label="拍照添加"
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
          title="选择工作目录"
          aria-label="工作目录"
        >
          <FolderOpen />
          <span>工作目录{task?.roots.length ? ' · ' + task.roots.length : ''}</span>
        </button>
      )}
      <Menu
        className="quiet tool-btn"
        label="使用方法"
        side="top"
        items={[
          ...canUse.map((m) => ({
            label: m.name,
            checked: m.id === draft.methodId,
            icon: <BookMarked />,
            detail: m.recipe
              ? '本机复算 · ' + describe(m.recipe)
              : local && m.shortcut
                ? templates[m.shortcut].hint
                : m.description,
            action: () => update({ methodId: m.id, skill: undefined }),
          })),
          {
            label: '外部事项',
            icon: <Link2 />,
            detail: owner ? '核对 GitHub 链接或复用副本' : '复用主机已核对的资料',
            action: () => modal('sources'),
          },
          {
            label: '并行查证',
            icon: <UsersRound />,
            checked: draft.text.startsWith(teamwork),
            disabled: local || !!revising || task?.parent?.mode === 'delegate',
            detail: local ? '需选择对话模型' : '把独立问题交给最多四位助手，增加模型调用',
            action: () =>
              update({
                text: draft.text.startsWith(teamwork)
                  ? draft.text.slice(teamwork.length)
                  : teamwork + draft.text,
              }),
          },
          {
            label: '独立复核',
            icon: <FileSearch />,
            checked: draft.review,
            disabled: !!revising || (local && !draft.review),
            detail: local ? '需选择对话模型' : '仅本轮 · 另请模型查原件、找反例，增加一次调用',
            action: () => update({ review: !draft.review }),
          },
          {
            label: '指定交付文件',
            icon: <FileCheck2 />,
            detail: editor.target ? deliverables[editor.target].label : '工作簿、文档或可编辑工程',
            action: () => chooseTarget(true),
          },
          {
            label: '制作短片',
            icon: <Clapperboard />,
            detail: '按顺序添加素材或重开工程包',
            action: () => {
              update({
                methodId: undefined,
                skill: undefined,
                model: 'workbench',
                required: 'cut',
                text: draft.text.startsWith('/剪辑') ? draft.text : '/剪辑 ' + draft.text,
              })
              if (!attachmentCount(draft)) fileInput.current?.click()
            },
          },
          ...(owner && window.cogine?.selectWindow
            ? [
                {
                  label: '连接桌面窗口',
                  icon: <Monitor />,
                  detail: '选择一个窗口，核对后交给助手操作',
                  action: () => void connectDesktop(notice).catch((e) => notice(message(e))),
                },
              ]
            : []),
          ...skills.map((s) => ({
            label: s.name,
            checked: s.id === draft.skill?.id && s.version === draft.skill?.version,
            icon: <Blocks />,
            detail: s.detail || '本机技能',
            action: () => update({ methodId: undefined, skill: { id: s.id, version: s.version! } }),
          })),
          ...(owner
            ? [
                {
                  label: '管理方法',
                  icon: <SlidersHorizontal />,
                  action: () => modal('methods'),
                },
                { label: '扩展与工具', icon: <Blocks />, action: () => modal('extensions') },
              ]
            : !canUse.length
              ? [{ label: '暂无可用方法', disabled: true, action: () => {} }]
              : []),
        ]}
      >
        <Layers3 />
        <span>方法</span>
        <ChevronDown size={12} />
      </Menu>
      <span className="push" />
      {!revising && model?.id.startsWith('ollama/qwen3') && (
        <IconButton
          label="深度思考"
          className={draft.think ? 'thinking' : ''}
          aria-pressed={draft.think}
          onClick={() => update({ think: !draft.think })}
        >
          <Brain />
        </IconButton>
      )}
      {active && canRevise ? (
        <SelectLine
          label="发送方式"
          value={revising ? 'patch' : 'queue'}
          onChange={(mode) =>
            revise(
              mode === 'patch'
                ? { turnId: active.id, revision: active.revision, attempt: active.attempt }
                : undefined,
            )
          }
          options={[
            { value: 'queue', label: '排队发送' },
            { value: 'patch', label: '本轮改口' },
          ]}
        >
          {revising ? '本轮改口' : '排队发送'}
        </SelectLine>
      ) : (
        <SelectLine
          label="选择模型"
          value={draft.model}
          onChange={(model) =>
            model === '__connect' ? modal('models') : update({ model, think: false })
          }
          options={[
            ...(!model ? [{ value: draft.model, label: '模型不可用' }] : []),
            ...home.models.map((m) => ({ value: m.id, label: m.provider + ' · ' + m.name })),
            ...(home.canConfigureModels ? [{ value: '__connect', label: '管理模型服务…' }] : []),
          ]}
        >
          <span className="ellipsis">{model?.name ?? '选择模型'}</span>
        </SelectLine>
      )}
      {active && !revising && !draft.text.trim() && !attachmentCount(draft) ? (
        <IconButton
          label="停止当前运行"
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
          label={revising ? '应用改口' : active || task?.paused ? '加入队列' : '发送'}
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
