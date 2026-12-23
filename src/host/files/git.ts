import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { devNull } from 'node:os'
import { delimiter, isAbsolute, join, basename, dirname } from 'node:path'
import { promisify } from 'node:util'
import { isUtf8 } from 'node:buffer'
import type { Change, Changes, Patch, Side } from '../../protocol/changes.ts'
import { sideLabels } from '../../protocol/changes.ts'
import { check, WorkError } from '../errors.ts'
import { digest, stable, type Store } from '../store.ts'
import { scoped, permitted, sourceBytes, attach } from './resources.ts'

const run = promisify(execFile)
const maxPatch = 480000
const maxFiles = 600
function executable() {
  const name = process.platform === 'win32' ? 'git.exe' : 'git'
  const dirs = (process.env.PATH ?? '').split(delimiter)
  const git = dirs
    .filter(isAbsolute)
    .map((d) => join(d, name))
    .find((p) => existsSync(p))
  check(git, 'git_missing', '主机找不到 Git，请安装后重启工作台。', 422)
  return git
}
function invocation(args: string[]) {
  return [
    '--no-pager',
    '--no-optional-locks',
    '--literal-pathspecs',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.hooksPath=' + devNull,
    '-c',
    'core.quotePath=false',
    '-c',
    'diff.suppressBlankEmpty=false',
    ...args,
  ]
}
function gitEnv() {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: process.env.HOME,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    LC_ALL: 'C',
  }
}
export function inGit(path: string) {
  for (let p = path; p !== dirname(p); p = dirname(p)) if (existsSync(join(p, '.git'))) return true
  return false
}

// Bind a reviewed replacement to this path's staged mode and blob, not to
// unrelated edits, index refreshes or another file in the same worktree.
// The last comparison is synchronous with the host's local rename.
export function indexEntry(file: string) {
  const cwd = dirname(file)
  if (!inGit(cwd)) return
  let value: Buffer
  try {
    value = execFileSync(
      executable(),
      invocation(['ls-files', '--stage', '-z', '--', basename(file)]),
      {
        cwd,
        windowsHide: true,
        timeout: 1600,
        maxBuffer: 16384,
        env: gitEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        killSignal: 'SIGKILL',
      },
    )
  } catch {
    throw new WorkError('git_index', '暂时无法核对 Git 暂存区。请检查目录或另存。')
  }
  if (!value.length) return 'untracked'
  check(
    /^100[0-7]{3} [a-f0-9]{40,64} 0\t[^\0]+\0$/u.test(value.toString()),
    'git_conflict',
    '暂存区有未合并项或特殊文件，请先核对。',
  )
  return digest(value)
}

export async function git(cwd: string, args: string[], limit = 1024 * 1024) {
  const bin = executable()
  try {
    const { stdout } = await run(bin, invocation(args), {
      cwd,
      windowsHide: true,
      timeout: 8000,
      killSignal: 'SIGKILL',
      maxBuffer: limit,
      encoding: 'buffer',
      env: gitEnv(),
    })
    return stdout
  } catch (e) {
    const error = e as NodeJS.ErrnoException & { killed?: boolean }
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      throw new WorkError('git_limit', '改动范围太大，请缩小工作目录或选择较小的文件。', 413)
    if (error.killed) throw new WorkError('git_timeout', 'Git 读取超时，请选择更小的工作目录。', 408)
    throw new WorkError('git_read', '无法读取 Git 改动，请确认目录属于本机可读的 Git 工作区。', 422)
  }
}

async function environment(cwd: string) {
  // Repository filter drivers can run programs even for a status query.
  const names = (await git(cwd, ['config', '--includes', '--name-only', '--null', '--list']))
    .toString()
    .split('\0')
  check(
    !names.some((key) => /^filter\..+\.(?:clean|process)$/i.test(key)),
    'git_filter',
    '仓库设有自定义文件转换程序，请直接选择文件检查。',
    422,
  )
  return (await git(cwd, ['rev-parse', '--show-prefix'])).toString().replace(/\n$/, '')
}

// Porcelain v2 paths are relative to the repository root, including in a
// nested project. Restrict BOTH the Git request and every returned path.
export async function changes(db: Store, rootId: string): Promise<Changes> {
  const root = db.require('roots', rootId)
  const cwd = scoped(root, '')
  const prefix = await environment(cwd)
  const data = await git(
    cwd,
    [
      'status',
      '--porcelain=v2',
      '--branch',
      '-z',
      '--no-renames',
      '--no-ahead-behind',
      '--untracked-files=all',
      '--ignore-submodules=all',
      '--',
      '.',
    ],
    4 * 1024 * 1024,
  )
  const files: Change[] = []
  let head = '',
    branch = '',
    omitted = 0,
    more = false
  for (const line of data.toString().split('\0')) {
    if (line.startsWith('# branch.oid ')) head = line.slice(13)
    if (line.startsWith('# branch.head ')) branch = line.slice(14)
    if (!line || line.startsWith('#')) continue
    const record = /^1 (..) (?:[^ ]+ ){6}([\s\S]+)$/.exec(line)
    const path = line.startsWith('? ') ? line.slice(2) : record?.[2]
    const rel = path?.startsWith(prefix) ? path.slice(prefix.length) : ''
    if (!rel || !rel.split('/').every((p) => p && permitted(p)) || /[\x00-\x1f\x7f\ufffd]/.test(rel)) {
      omitted++
      continue
    }
    function add(side: Side, status: string) {
      if (files.length < maxFiles) files.push({ path: rel, side, status })
      else more = true
    }
    if (!record) add('new', '?')
    else {
      const [index, work] = record[1]!
      if (index && index !== '.') add('index', index)
      if (work && work !== '.') add('working', work)
    }
  }
  return { branch, head, files, more, omitted }
}
function untracked(db: Store, rootId: string, path: string) {
  const bytes = sourceBytes(db, rootId, path)
  check(bytes.length <= maxPatch, 'git_limit', '新文件太大，请直接添加原件。', 413)
  check(isUtf8(bytes) && !bytes.includes(0), 'git_binary', '二进制文件请直接添加原件。', 422)
  const data = bytes.toString()
  const lines = data ? data.replace(/\n$/, '').split('\n') : []
  const header = ['diff --git a/' + path + ' b/' + path, 'new file', '--- /dev/null', '+++ b/' + path]
  if (lines.length) header.push('@@ -0,0 +1,' + lines.length + ' @@')
  return (
    [
      ...header,
      ...lines.map((l) => '+' + l),
      ...(data && !data.endsWith('\n') ? ['\\ No newline at end of file'] : []),
    ].join('\n') + '\n'
  )
}
export async function review(db: Store, rootId: string, path: string, side: Side): Promise<Patch> {
  const { files, head, branch } = await changes(db, rootId)
  const item = files.find((f) => f.path === path && f.side === side)
  check(item, 'git_changed', '改动列表已变化，请刷新后重新选择。')
  const root = db.require('roots', rootId)
  let text: string
  if (side === 'new') text = untracked(db, rootId, path)
  else {
    const raw = await git(
      scoped(root, ''),
      [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--ignore-submodules=all',
        '--no-renames',
        '--no-color',
        '--relative',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        ...(side === 'index' ? ['--cached'] : []),
        '--',
        path,
      ],
      maxPatch,
    )
    check(isUtf8(raw) && !raw.includes(0), 'git_binary', '文件无法按 UTF-8 显示，请直接添加原件。', 422)
    text = raw.toString()
    // A file replaced by a directory can cause a literal pathspec to match its children.
    check(!text.includes('\ndiff --git '), 'git_changed', '路径已变成多份差异，请刷新并选择单个文件。')
  }
  check(
    text && !/^Binary files .* differ$/m.test(text),
    'git_binary',
    '暂无可预览的文字差异，请刷新或直接添加原件。',
    422,
  )
  let added = 0,
    deleted = 0,
    count = 0,
    hunk = false
  for (const line of text.split('\n')) {
    check(++count <= 12000, 'git_limit', '差异超过 12,000 行，请缩小改动范围。', 413)
    if (line.startsWith('@@')) hunk = true
    if (hunk && line.startsWith('+')) added++
    if (hunk && line.startsWith('-')) deleted++
  }
  const hash = digest(stable([rootId, head, branch, item, text]))
  return { ...item, branch, head, text, hash, added, deleted }
}
export async function capturePatch(db: Store, rootId: string, path: string, side: Side, hash: string) {
  const patch = await review(db, rootId, path, side)
  check(patch.hash === hash, 'git_changed', '文件已变化，请刷新并核对新版差异。')
  const root = db.require('roots', rootId)
  const info = [root.name, patch.branch, patch.head.slice(0, 12), sideLabels[side]].join(' · ')
  const name =
    sideLabels[side] +
    '-' +
    [...basename(path)].slice(0, 45).join('') +
    '-' +
    hash.slice(0, 7) +
    '.diff'
  return attach(db, name, Buffer.from(info + '\n' + patch.path + '\n\n' + patch.text))
}
