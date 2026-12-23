import { existsSync, lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import { join, relative, isAbsolute, sep, resolve } from 'node:path'
import { check, WorkError } from '../errors.ts'

export type Notice = { record: string; reason: string }
export function problem(error: unknown) {
  return error instanceof WorkError ? error.message : '无法读取或格式不受支持'
}
export function time(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 8.64e15)
    return value < 1e11 ? value * 1000 : value
  if (typeof value !== 'string') return 0
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}
function outer(a: string, b: string) {
  const name = relative(a, b)
  return name === '..' || name.startsWith('..' + sep) || isAbsolute(name)
}
export function disjoint(a: string, b: string) {
  function canonical(input: string): string {
    const target = resolve(input)
    if (existsSync(target)) return realpathSync(target)
    const parent = resolve(target, '..')
    if (parent === target) return target
    return join(canonical(parent), relative(parent, target))
  }
  const x = canonical(a),
    y = canonical(b)
  check(outer(x, y) && outer(y, x), 'overlap', '请用互不包含的来源目录和目标空间')
}

// Enumerate only known, regular files. The source application may point at
// credentials, synced folders or an entirely different machine's absolute paths.
export class Snapshot {
  readonly root: string
  constructor(root: string) {
    this.root = realpathSync(root)
    check(lstatSync(this.root).isDirectory(), 'invalid_source', '请选择旧版工作目录的只读副本')
  }
  path(...parts: string[]) {
    let path = this.root
    for (const part of parts) {
      check(
        !/[\\/\0:]/.test(part) && part.length > 0 && part !== '.' && part !== '..',
        'invalid_name',
        '跳过非本地文件名',
      )
      path = join(path, part)
      const entry = lstatSync(path, { throwIfNoEntry: false })
      if (!entry) return
      check(!entry.isSymbolicLink(), 'linked', '请先导出符号链接指向的副本')
    }
    return path
  }
  dir(...parts: string[]) {
    const path = this.path(...parts)
    return path && lstatSync(path).isDirectory() ? new Snapshot(path) : undefined
  }
  children() {
    return readdirSync(this.root, { withFileTypes: true })
      .filter((x) => x.isDirectory())
      .map((x) => x.name)
      .sort()
  }
  read(...parts: string[]) {
    const file = this.path(...parts)
    if (!file) return
    const info = lstatSync(file)
    check(info.isFile() && info.size <= 64 * 1024 * 1024, 'too_large', '请先用旧版导出可读的分段副本')
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  }
  json(...parts: string[]): unknown {
    const text = this.read(...parts)
    if (text === undefined) return
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new WorkError('invalid_json', '文件不是有效的 JSON')
    }
  }
}
