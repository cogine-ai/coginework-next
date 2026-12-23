import { join, resolve, dirname, basename } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync, lstatSync, realpathSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { decodeGuide, guideFiles, type Guide } from '../../protocol/method-guide.ts'
import { check, WorkError } from '../errors.ts'
import { digest } from '../store.ts'

export function readPublicText(file: string) {
  const s = lstatSync(file, { throwIfNoEntry: false })
  check(s?.isFile() && s.size <= 140000, 'bad_material', '请检查公开文本文件 ' + basename(file))
  const value = readFileSync(file)
  check(isUtf8(value) && !value.includes(0), 'bad_text', '只支持 UTF-8 公开文本。')
  return value.toString()
}
export function readMethodDirectory(path: string) {
  const root = resolve(path)
  check(
    lstatSync(root).isDirectory() && lstatSync(join(root, 'example')).isDirectory(),
    'bad_folder',
    '请检查方法与 example 目录。',
  )
  return decodeGuide((name) => readPublicText(join(root, name)))
}
export function writeMethodDirectory(path: string, value: Guide) {
  const files = guideFiles(value)
  const parent = realpathSync(dirname(path))
  const root = join(parent, basename(path))
  check(
    parent !== root && !lstatSync(root, { throwIfNoEntry: false }),
    'exists',
    '请使用全新的目录，不会覆盖已有文件。',
  )
  mkdirSync(root, { mode: 0o700 })
  try {
    mkdirSync(join(root, 'example'), { mode: 0o700 })
    const manifest = Object.entries(files).map(([path, text]) => {
      writeFileSync(join(root, path), text, { flag: 'wx', mode: 0o600, flush: true })
      return { path, size: Buffer.byteLength(text), hash: digest(text) }
    })
    const read = guideFiles(readMethodDirectory(root))
    check(
      manifest.every((item) => item.hash === digest(read[item.path]!)),
      'changed',
      '方法目录已被修改，请核对。',
    )
    return { root, files: manifest }
  } catch (e) {
    // Preserve any partially written files for inspection.
    if (e instanceof WorkError) throw e
    throw new WorkError('write_failed', '未写完，请检查新目录 ' + root + '，已保留现有内容。')
  }
}
