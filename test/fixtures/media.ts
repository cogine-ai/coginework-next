import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'

export const canRender =
  spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0
export function footage(dir: string, name: string, color: string, freq: number) {
  const path = join(dir, name)
  execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'color=' +
      color +
      ':size=640x360:duration=1.52:rate=25,drawbox=x=0:y=82:w=640:h=8:color=white@0.3:t=fill,drawbox=x=520:y=82:w=64:h=64:color=white@0.5:t=fill',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=' + freq + ':sample_rate=48000:duration=1.52',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    '-threads',
    '1',
    '-shortest',
    path,
  ])
  return readFileSync(path)
}
export function frame(path: string, at: number) {
  return execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-nostdin',
      '-ss',
      String(at),
      '-i',
      path,
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgb24',
      '-f',
      'rawvideo',
      '-',
    ],
    { maxBuffer: 5000000 },
  )
}
export function tone(path: string, at: number) {
  const b = execFileSync('ffmpeg', [
    '-loglevel',
    'error',
    '-nostdin',
    '-ss',
    String(at),
    '-i',
    path,
    '-vn',
    '-t',
    '0.5',
    '-f',
    's16le',
    '-ac',
    '1',
    '-ar',
    '48000',
    '-',
  ])
  let zero = 0
  for (let i = 2; i < b.length; i += 2) if (b.readInt16LE(i - 2) < 0 && b.readInt16LE(i) >= 0) zero++
  return 2 * zero
}
