import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { constants } from 'node:fs'
import { open, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { checkOutputContent } from '../files/output-content.ts'
import { check, WorkError } from '../errors.ts'
import type { Output } from '../files/artifacts.ts'
import { fileData } from './skill-documents.ts'
import type { SkillDocument } from '../../protocol/skill-files.ts'

// A trusted, individually approved local program, never a shell command.
// Isolate its work files and environment. Native interpreters can still
// access host resources and must not be represented as a security sandbox.
export type ProgramRun = {
  path: string
  engine: 'node' | 'python'
  args: string[]
  inputs: { name: string; bytes: Uint8Array }[]
  outputs: string[]
  documents: SkillDocument[]
}
export const limitMs = 60_000
async function execute(folder: string, plan: ProgramRun, signal: AbortSignal, timeoutMs: number) {
  const node = plan.engine === 'node'
  const executable = node ? process.execPath : process.platform === 'win32' ? 'python.exe' : 'python3'
  const flags = node
    ? ['--permission', '--allow-fs-read=' + folder, '--allow-fs-write=' + join(folder, 'out')]
    : ['-E', '-s', '-B']
  const env: NodeJS.ProcessEnv = {
    LANG: 'en_US.UTF-8',
    HOME: folder,
    TMP: folder,
    TEMP: folder,
    TMPDIR: folder,
    PATH: process.env.PATH,
    ...(process.platform === 'win32'
      ? { SystemRoot: process.env.SystemRoot, USERPROFILE: folder }
      : {}),
    ...(node && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
  }
  signal.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const processGroup = process.platform !== 'win32'
    const child = spawn(executable, [...flags, join(folder, plan.path), ...plan.args], {
      cwd: folder,
      env,
      shell: false,
      windowsHide: true,
      detached: processGroup,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout: Buffer[] = [],
      stderr: Buffer[] = []
    let size = 0,
      reason = ''
    function stop(message: string) {
      if (reason) return
      reason = message
      if (processGroup && child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL')
          return
        } catch {
          /* the group may have already exited */
        }
      }
      child.kill('SIGKILL')
    }
    const cancel = () => stop('已停止运行，请核对程序是否产生了其他影响。')
    const timer = setTimeout(() => stop('程序运行超时，已请求停止。'), timeoutMs)
    const clear = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    signal.addEventListener('abort', cancel, { once: true })
    const collect = (chunks: Buffer[]) => (data: Buffer) => {
      size += data.length
      if (size > 512 * 1024) stop('程序输出超过 512 KB，已停止。')
      else chunks.push(data)
    }
    child.stdout.on('data', collect(stdout))
    child.stderr.on('data', collect(stderr))
    child.once('error', () => {
      clear()
      reject(
        new WorkError(
          'effect_rejected',
          node ? '无法启动 Node.js。' : '无法启动 Python 3，请在主机确认运行环境。',
        ),
      )
    })
    child.once('close', (code) => {
      clear()
      if (reason) return reject(new WorkError('program_interrupted', reason))
      const output = Buffer.concat(stdout).toString('utf8').trim()
      if (code !== 0) {
        const error = (Buffer.concat(stderr).toString('utf8').trim() || output)
          .slice(-1200)
          .replaceAll(folder, '<技能目录>')
        return reject(
          new WorkError(
            'effect_rejected',
            '技能程序未成功结束，请核对运行依赖和参数。' + (error ? '\n' + error : ''),
          ),
        )
      }
      resolve(output.length > 12000 ? output.slice(0, 12000) + '\n（程序输出超过展示范围）' : output)
    })
  })
}

async function produced(folder: string, name: string): Promise<Output> {
  let handle
  try {
    const path = join(folder, 'out', name)
    check((await realpath(path)) === path, 'invalid_output', '输出路径已变化。')
    handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    )
    const info = await handle.stat()
    check(
      info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= 8_000_000,
      'invalid_output',
      '未得到可读的常规文件。',
    )
    const bytes = await handle.readFile()
    const current = await handle.stat()
    check(
      bytes.byteLength === info.size && current.mtimeMs === info.mtimeMs,
      'invalid_output',
      '输出文件仍在变化。',
    )
    const kind = /\.md$/i.test(name) ? 'markdown' : /\.txt$/i.test(name) ? 'text' : 'file'
    checkOutputContent(name, bytes)
    return { name, kind, bytes }
  } catch (error) {
    if (error instanceof WorkError && error.code === 'invalid_content')
      throw new WorkError('effect_rejected', error.message)
    throw new WorkError(
      'effect_rejected',
      '未取得可交付的文件 out/' + name + '。请确认文件名、格式和大小（单份上限 8 MB）。',
    )
  } finally {
    await handle?.close()
  }
}
export async function runProgram(plan: ProgramRun, signal: AbortSignal, timeoutMs = limitMs) {
  const folder = await mkdtemp(join(await realpath(tmpdir()), 'cw-program-'))
  try {
    for (const dir of ['inputs', 'out']) await mkdir(join(folder, dir), { mode: 0o700 })
    for (const file of plan.documents) {
      const path = join(folder, file.path)
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(path, fileData(file), { flag: 'wx', mode: 0o600 })
    }
    for (const input of plan.inputs)
      await writeFile(join(folder, 'inputs', input.name), input.bytes, { flag: 'wx', mode: 0o600 })
    const text = await execute(folder, plan, signal, timeoutMs)
    signal.throwIfAborted()
    const outputs: Output[] = []
    for (const name of plan.outputs) outputs.push(await produced(folder, name))
    return { text, outputs }
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}
