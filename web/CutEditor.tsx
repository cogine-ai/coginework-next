import { tr } from './i18n/editors.ts'
import { useState, useRef, useEffect } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Download,
  Pause,
  Play,
  Replace,
  Save,
  Undo2,
  Video,
} from 'lucide-react'
import { type Cut, type Clip, isFootage, timeline, cutSchema } from '../src/protocol/cut.ts'
import type { Artifact } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'
import { read, save, scope } from './state/drafts.ts'
import { useDesk } from './context.ts'
import { IconButton, Spinner } from './ui.tsx'

type Props = { artifact: Artifact; version: number; project: Cut }
type Draft = { clips: Clip[]; assets: Cut['assets']; selected: string }
function Seconds({
  ms,
  min,
  max,
  disabled,
  update,
}: {
  ms: number
  min: number
  max: number
  disabled: boolean
  update: (ms: number) => void
}) {
  const [input, write] = useState(String(ms / 1000))
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (field.current !== document.activeElement) write(String(ms / 1000))
  }, [ms])
  return (
    <input
      ref={field}
      type="number"
      min={min}
      max={max}
      step="0.001"
      value={input}
      disabled={disabled}
      onChange={(e) => {
        write(e.target.value)
        const n = e.target.valueAsNumber
        const v = Math.round(n * 1000)
        if (Number.isFinite(n) && n >= min && n <= max && v !== ms) update(v)
      }}
      onBlur={() => write(String(ms / 1000))}
    />
  )
}

export default function CutEditor({ artifact, version, project }: Props) {
  const { item, home, canEdit, send, tool, toast } = useDesk()
  const available = canEdit && !item?.task.archived
  const key = scope(home) + '.cut.' + artifact.id + '.' + version
  const focus = scope(home) + '.cut.active.' + artifact.id
  const fallback = { ...project, selected: read(sessionStorage, focus, project.clips[0]!.id) }
  const [draft, set] = useState<Draft>(() => {
    const saved = read<Draft | null>(sessionStorage, key, null)
    if (!saved) return fallback
    const checked = cutSchema.safeParse({
      format: project.format,
      clips: saved.clips,
      assets: saved.assets,
    })
    if (!checked.success) return fallback
    return {
      ...checked.data,
      selected: checked.data.clips.some((c) => c.id === saved.selected)
        ? saved.selected
        : project.clips[0]!.id,
    }
  })
  const { clips, assets, selected } = draft
  const index = Math.max(
    0,
    clips.findIndex((c) => c.id === selected),
  )
  const clip = clips[index]!
  const asset = assets.find((a) => a.id === clip.source)!
  const [playing, play] = useState(false)
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const [undo, history] = useState<Draft[]>([])
  const video = useRef<HTMLVideoElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const dirty = JSON.stringify(clips) !== JSON.stringify(project.clips)
  const changed = artifact.version !== version
  const duration = clips.reduce((n, c) => n + c.durationMs, 0)
  const record = (next: Draft) => {
    set(next)
    if (
      !save(
        sessionStorage,
        key,
        JSON.stringify(next.clips) === JSON.stringify(project.clips) ? null : next,
      )
    )
      toast(tr('当前修改仅暂存在编辑器中'))
  }
  function commit(next: Draft) {
    play(false)
    history((previous) => [...previous.slice(-39), draft])
    record(next)
  }
  function revise(patch: Partial<Clip>, sources = assets) {
    const next = clips.map((c) => (c.id === clip.id ? { ...c, ...patch } : c))
    if (next.reduce((n, c) => n + c.durationMs, 0) > 120000) {
      warn(tr('整片最长 120 秒，请先缩短其他片段。'))
      return
    }
    warn('')
    commit({
      ...draft,
      clips: next,
      assets: sources.filter((a) => next.some((c) => c.source === a.id)),
    })
  }
  function move(offset: number) {
    const next = [...clips]
    next.splice(index, 1)
    next.splice(index + offset, 0, clip)
    commit({ ...draft, clips: next })
  }
  useEffect(() => {
    const el = video.current
    let ac = false
    let timer: number | undefined
    function start() {
      if (ac) return
      if (el) {
        el.volume = clip.volume / 100
        el.currentTime = clip.startMs / 1000
        if (playing)
          void el.play().catch(() => {
            if (!ac) play(false)
          })
        else el.pause()
      }
      if (playing)
        timer = window.setTimeout(() => {
          if (index === clips.length - 1) play(false)
          else set((prev) => ({ ...prev, selected: clips[index + 1]!.id }))
        }, clip.durationMs)
    }
    if (el && el.readyState < 1) el.addEventListener('loadedmetadata', start, { once: true })
    else start()
    return () => {
      ac = true
      el?.removeEventListener('loadedmetadata', start)
      el?.pause()
      window.clearTimeout(timer)
    }
  }, [playing, selected, clip.source, clip.startMs, clip.durationMs, clip.volume])
  async function replace(file: File) {
    lock(true)
    warn('')
    play(false)
    try {
      const ref = await client.upload(file.name, file)
      if (!isFootage(ref.mime)) throw new Error(tr('请使用视频或静态图片'))
      revise({ source: ref.id, startMs: 0 }, [...assets.filter((a) => a.id !== ref.id), ref])
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  async function apply(render: boolean) {
    if (busy) return
    lock(true)
    warn('')
    play(false)
    try {
      const target = { taskId: artifact.taskId, artifactId: artifact.id, version }
      if (render) {
        await send({ kind: 'cut.export', ...target })
        toast(tr('已提交导出，可在对话中查看进度'))
      } else {
        if (!timeline.safeParse(clips).success)
          throw new Error(tr('每段 0.2 至 60 秒，整片最多 120 秒。'))
        const result = await send({ kind: 'cut.edit', ...target, clips })
        save(sessionStorage, key, null)
        save(sessionStorage, focus, clip.id)
        tool({ type: 'artifact', id: artifact.id, version: result.revision })
        toast(tr('已保存短片工程'))
      }
    } catch (e) {
      warn(message(e))
    } finally {
      lock(false)
    }
  }
  const image = asset.mime.startsWith('image/')
  return (
    <section className="cut">
      <div className="cut-picture">
        {image ? (
          <img src={client.asset(clip.source, true)} alt={asset.name} />
        ) : (
          <video
            key={clip.source}
            ref={video}
            playsInline
            preload="auto"
            src={client.asset(clip.source, true)}
            onError={() => {
              play(false)
              warn(tr('当前浏览器无法播放该素材，工程仍可编辑。'))
            }}
          />
        )}
        {!!clip.caption && (
          <div className="cut-copy">
            <span>{clip.caption}</span>
          </div>
        )}
      </div>
      <div className="line">
        <IconButton
          label={playing ? tr('停止预览') : tr('从选中片段预览')}
          onClick={() => play(!playing)}
        >
          {playing ? <Pause /> : <Play />}
        </IconButton>
        <span>{tr('{0} / {1} 段', index + 1, clips.length)}</span>
        <span className="muted">{tr('{0} 秒', (duration / 1000).toFixed(1))}</span>
        <span className="push" />
        {available && (
          <>
            <IconButton
              label={tr('撤销片段修改')}
              disabled={busy || !undo.length}
              onClick={() => {
                play(false)
                record(undo.at(-1)!)
                history(undo.slice(0, -1))
              }}
            >
              <Undo2 />
            </IconButton>
            <button className="primary" disabled={busy || !dirty} onClick={() => void apply(false)}>
              <Save />
              {tr('保存工程')}
            </button>
          </>
        )}
      </div>
      <div className="cut-strip">
        {clips.map((c, i) => {
          const source = assets.find((a) => a.id === c.source)!
          return (
            <button
              key={c.id}
              aria-label={tr('片段 {0}', i + 1)}
              aria-pressed={c.id === selected}
              disabled={busy}
              onClick={() => {
                play(false)
                record({ ...draft, selected: c.id })
              }}
            >
              <span className="line">
                <Video /> {i + 1}
                <span className="push" />
                {c.durationMs / 1000}s
              </span>
              <span className="ellipsis">{source.name}</span>
            </button>
          )
        })}
      </div>

      <div className="line">
        <strong>{tr('第 {0} 段', index + 1)}</strong>
        <span className="ellipsis muted" title={asset.name}>
          {asset.name}
        </span>
        <span className="push" />
        {available && (
          <>
            <IconButton label={tr('片段前移')} disabled={busy || index === 0} onClick={() => move(-1)}>
              <ChevronLeft />
            </IconButton>
            <IconButton
              label={tr('片段后移')}
              disabled={busy || index === clips.length - 1}
              onClick={() => move(1)}
            >
              <ChevronRight />
            </IconButton>
            <input
              ref={input}
              type="file"
              hidden
              aria-label={tr('选择替换素材')}
              accept=".mp4,.mov,.webm,.jpg,.jpeg,.png,.webp"
              onChange={(e) => {
                const f = e.target.files?.[0]
                e.target.value = ''
                if (f) void replace(f)
              }}
            />
            <button className="secondary" disabled={busy} onClick={() => input.current?.click()}>
              <Replace />
              {tr('替换')}
            </button>
          </>
        )}
      </div>
      <label className="field">
        {tr('片段字幕')}
        <textarea
          rows={2}
          maxLength={120}
          value={clip.caption}
          readOnly={!available || busy}
          onChange={(e) => revise({ caption: e.target.value })}
        />
      </label>
      <div className="fields">
        <label className="field">
          {tr('素材入点（秒）')}
          <Seconds
            key={clip.id + '-start-' + clip.source}
            ms={clip.startMs}
            min={0}
            max={3600}
            disabled={busy || image || !available}
            update={(startMs) => revise({ startMs })}
          />
        </label>
        <label className="field">
          {tr('时长（秒）')}
          <Seconds
            key={clip.id + '-length'}
            ms={clip.durationMs}
            min={0.2}
            max={60}
            disabled={busy || !available}
            update={(durationMs) => revise({ durationMs })}
          />
        </label>
      </div>
      {!image && (
        <label className="line">
          {tr('原音')}
          <input
            type="range"
            min="0"
            max="100"
            value={clip.volume}
            disabled={busy || !available}
            onChange={(e) => revise({ volume: Number(e.target.value) })}
          />
          {clip.volume}%
        </label>
      )}
      {changed && (
        <p className="muted">
          {tr('已有第 {0} 版。只会合并你改过且没有冲突的字段。', artifact.version)}
        </p>
      )}
      {dirty && (
        <div className="line">
          <small className="muted">{tr('改动暂存在此标签页，保存工程后可导出。')}</small>
          <button
            disabled={busy}
            className="quiet"
            onClick={() => {
              commit(fallback)
              warn('')
            }}
          >
            {tr('放弃修改')}
          </button>
        </div>
      )}
      {!!error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="actions">
        <a
          className="secondary"
          href={client.bundle(artifact.id, version)}
          download={artifact.name.replace(/\.json$/, '.zip')}
        >
          <Download />
          {tr('工程包 · v{0}', version)}
        </a>
        {available && (
          <button
            className="primary"
            disabled={busy || dirty || !!item?.task.active}
            onClick={() => void apply(true)}
          >
            {busy ? <Spinner /> : <Clapperboard />}
            {tr('导出 MP4')}
          </button>
        )}
      </div>
    </section>
  )
}
