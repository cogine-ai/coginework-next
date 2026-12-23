import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join, dirname, isAbsolute } from 'node:path'
import { tmpdir } from 'node:os'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises'
import type { Cut } from '../../protocol/cut.ts'
import { check, WorkError } from '../errors.ts'
import { acceptedTurn } from './actions.ts'
import { readResource, maxResourceBytes } from './resources.ts'
import { deliver } from './artifacts.ts'
import type { Job, Work } from '../work.ts'
import { parseCut } from './cuts.ts'

const run = promisify(execFile)
const suffix = process.platform === 'win32' ? '.exe' : ''
const formats: Record<string, string> = {
  'video/mp4': 'mov',
  'video/quicktime': 'mov',
  'video/webm': 'matroska',
  'image/png': 'png_pipe',
  'image/jpeg': 'jpeg_pipe',
  'image/webp': 'webp_pipe',
}
function binary(program: 'ffmpeg' | 'ffprobe') {
  const explicit = process.env.CW_FFMPEG
  const name = program + suffix
  if (explicit && isAbsolute(explicit))
    return program === 'ffmpeg' ? explicit : join(dirname(explicit), name)
  if (process.platform === 'darwin') {
    for (const path of ['/opt/homebrew/bin', '/usr/local/bin'])
      if (existsSync(join(path, name))) return join(path, name)
  }
  return name
}
async function invoke(
  program: 'ffmpeg' | 'ffprobe',
  flags: string[],
  dir: string,
  signal: AbortSignal,
) {
  try {
    const data = await run(binary(program), ['-hide_banner', '-loglevel', 'error', ...flags], {
      cwd: dir,
      timeout: program === 'ffmpeg' ? 180000 : 12000,
      signal,
      windowsHide: true,
      maxBuffer: 384000,
      killSignal: 'SIGKILL',
    })
    return data.stdout
  } catch (e) {
    if (signal.aborted) throw new WorkError('aborted', '已停止导出')
    const error = e as NodeJS.ErrnoException & { stderr?: string }
    if (error.code === 'ENOENT')
      throw new WorkError('no_encoder', '主机需要安装 FFmpeg 和 ffprobe 才能导出 MP4。可先下载工程包。')
    if (process.env.CW_MEDIA_DEBUG === '1') console.error('Media process', error.stderr?.slice(-800))
    throw new WorkError('bad_media', '无法解码或合成这段素材，请核对文件、入点和编码器。', 422)
  }
}
async function probe(dir: string, file: string, format: string, signal: AbortSignal) {
  const raw = await invoke(
    'ffprobe',
    [
      '-protocol_whitelist',
      'file',
      '-f',
      format,
      '-show_entries',
      'stream=codec_type,width,height,duration:format=duration',
      '-of',
      'json',
      file,
    ],
    dir,
    signal,
  )
  const { streams, format: info } = JSON.parse(raw) as {
    streams: { codec_type: string; width?: number; height?: number; duration?: string }[]
    format?: { duration?: string }
  }
  const v = streams.find((s) => s.codec_type === 'video')
  check(
    v?.width && v.height && v.width * v.height <= 16777216,
    'bad_picture',
    '画面尺寸无效或超过 1600 万像素',
  )
  return {
    duration: Number(v.duration ?? info?.duration),
    audio: streams.some((s) => s.codec_type === 'audio'),
  }
}
const width = 1280,
  height = 720
async function caption(text: string) {
  const { createCanvas } = await import('@napi-rs/canvas')
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.font = 'bold 36px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Arial",sans-serif'
  const rows: string[] = []
  let line = ''
  for (const ch of text.trim()) {
    if (ch === '\n' || ctx.measureText(line + ch).width > width - 160) {
      if (line) rows.push(line)
      line = ''
    }
    if (ch !== '\n') line += ch
  }
  if (line) rows.push(line)
  const visible = rows.slice(0, 8)
  check(visible.length === rows.length, 'caption_long', '字幕换行过多，请分成几段')
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const [i, row] of visible.entries()) {
    const w = Math.ceil(ctx.measureText(row).width) + 32
    const y = height - 76 - (visible.length - 1 - i) * 54
    ctx.fillStyle = 'rgba(0,0,0,0.68)'
    ctx.fillRect((width - w) / 2, y - 25, w, 50)
    ctx.fillStyle = 'white'
    ctx.fillText(row, width / 2, y)
  }
  return canvas.toBuffer('image/png')
}

async function render(dir: string, work: Work, cut: Cut, signal: AbortSignal) {
  const inputs: string[] = []
  const filters: string[] = []
  let stream = 0,
    total = 0
  const joinStreams: string[] = []
  for (const [i, clip] of cut.clips.entries()) {
    signal.throwIfAborted()
    const ref = work.db.require('resources', clip.source)
    const format = formats[ref.mime]
    check(
      format && cut.assets.find((a) => a.id === ref.id)?.hash === ref.hash,
      'stale_media',
      '素材和选择的版本不一致',
    )
    const file = 'media' + i
    await writeFile(join(dir, file), readResource(work.db, ref), { flag: 'wx' })
    const meta = await probe(dir, file, format, signal)
    const still = ref.mime.startsWith('image/')
    const duration = clip.durationMs / 1000,
      offset = still ? 0 : clip.startMs / 1000
    check(
      !offset || !Number.isFinite(meta.duration) || offset < meta.duration - 0.02,
      'bad_start',
      `第 ${i + 1} 段入点超出素材长度`,
    )
    const input = stream++
    inputs.push('-threads', '2', '-protocol_whitelist', 'file', '-f', format)
    if (offset) inputs.push('-ss', String(offset))
    inputs.push('-t', String(duration), '-i', file)
    const fit = `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`
    const label = clip.caption.trim() ? 'base' + i : 'v' + i
    filters.push(
      `[${input}:v:0]setpts=PTS-STARTPTS,${fit},tpad=stop_mode=clone:stop_duration=${duration},fps=25,trim=duration=${duration},format=yuv420p[${label}]`,
    )
    if (clip.caption.trim()) {
      const image = 'caption' + i + '.png'
      await writeFile(join(dir, image), await caption(clip.caption))
      inputs.push('-threads', '1', '-protocol_whitelist', 'file', '-f', 'png_pipe', '-i', image)
      filters.push(`[${label}][${stream++}:v]overlay=0:0:eof_action=repeat:format=yuv420[v${i}]`)
    }
    filters.push(
      (meta.audio && clip.volume > 0
        ? `[${input}:a:0]aformat=sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS,volume=${clip.volume / 100},apad`
        : 'anullsrc=r=48000:cl=stereo') + `,atrim=duration=${duration},asetpts=PTS-STARTPTS[a${i}]`,
    )
    joinStreams.push(`[v${i}][a${i}]`)
    total += duration
  }
  filters.push(`${joinStreams.join('')}concat=n=${cut.clips.length}:v=1:a=1[out][sound]`)
  await invoke(
    'ffmpeg',
    [
      '-nostdin',
      '-n',
      '-filter_complex_threads',
      '2',
      ...inputs,
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[out]',
      '-map',
      '[sound]',
      '-t',
      String(total),
      '-map_metadata',
      '-1',
      '-c:v',
      'libx264',
      '-threads',
      '3',
      '-preset',
      'veryfast',
      '-crf',
      '21',
      '-maxrate',
      '1740k',
      '-bufsize',
      '2700k',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '128k',
      '-movflags',
      '+faststart',
      '-fs',
      String(maxResourceBytes),
      'done.mp4',
    ],
    dir,
    signal,
  )
  const finished = await probe(dir, 'done.mp4', 'mov', signal)
  check(
    finished.audio && Math.abs(finished.duration - total) < 0.2,
    'incomplete_render',
    '导出时长不完整，请缩短素材后重试',
  )
  const file = join(dir, 'done.mp4')
  check((await stat(file)).size <= maxResourceBytes, 'too_large', '成片超过 30 MB，请缩短后重试')
  return await readFile(file)
}
let active = 0
export async function exportCut(work: Work, job: Job, resourceId: string, signal: AbortSignal) {
  const turn = acceptedTurn(work, job)
  const db = work.db
  const artifact = db.list(
    'artifacts',
    `AND parent=? AND json_extract(body,'$.kind')='cut' AND EXISTS (SELECT 1 FROM json_each(items.body,'$.editions') WHERE json_extract(value,'$.resource.id')=?) LIMIT 1`,
    job.taskId,
    resourceId,
  )[0]
  const selected = artifact?.editions.find((e) => e.resource.id === resourceId)
  check(artifact && selected, 'missing_project', '请在本任务中选择已有的短片版本')
  const cut = parseCut(readResource(db, selected.resource))
  check(active < 2, 'renderer_busy', '已有两份短片正在合成，请稍后重试')
  active++
  let dir: string | undefined
  try {
    dir = await mkdtemp(join(tmpdir(), 'cw-cut-'))
    work.step(job, {
      id: 'render',
      name: 'render_cut',
      status: 'running',
      summary: '正在导出第 ' + selected.version + ' 版',
    })
    const bytes = await render(dir, work, cut, signal)
    acceptedTurn(work, job)
    const name = artifact.name.replace(/\.cwcut\.json$/i, '') + '-v' + selected.version + '.mp4'
    const movie = deliver(work, job, turn.revision, { name, kind: 'video', bytes })
    work.step(job, {
      id: 'render',
      name: 'render_cut',
      status: 'done',
      summary: '已核对音视频轨和片长',
    })
    return (
      '已导出「' +
      movie.name +
      '」，共 ' +
      cut.clips.length +
      ' 段，工程第 ' +
      selected.version +
      ' 版。'
    )
  } finally {
    active--
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
  }
}
