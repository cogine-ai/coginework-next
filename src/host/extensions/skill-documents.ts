import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import {
  binaryPath,
  collectSkill,
  documentPath,
  documentsProblem,
  encodeDocument,
  skillSelection,
  type SkillDocument,
} from '../../protocol/skill-files.ts'
import { check, WorkError } from '../errors.ts'
import { digest } from '../store.ts'

type Entry = { path: string; sha256: string; bytes: number }
export const fileData = ({ path, text }: SkillDocument) =>
  Buffer.from(text, binaryPath(path) ? 'base64' : 'utf8')

export function inspectSkill(base: string, markdown: string) {
  const entries: Entry[] = []
  const inventory: { path: string; size: number }[] = []
  let count = 0
  function visit(relative: string, depth: number) {
    const current = join(base, relative)
    if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) return
    for (const item of readdirSync(current, { withFileTypes: true })) {
      if (item.name.startsWith('.') || item.name === 'node_modules' || item.name === '__pycache__')
        continue
      check(++count <= 4000, 'too_many', '技能目录中的项目过多')
      const path = relative ? relative + '/' + item.name : item.name
      if (item.isDirectory() && depth < 7) visit(path, depth + 1)
      if (!item.isFile() || !documentPath(path)) continue
      const info = lstatSync(join(base, path))
      if (info.isFile()) inventory.push({ path, size: info.size })
    }
  }
  visit('', 0)
  const walk = collectSkill(markdown, inventory)
  let next = walk.next()
  while (!next.done) {
    const path = next.value
    const data = readFileSync(join(base, path))
    entries.push({ path, sha256: digest(data), bytes: data.length })
    next = walk.next(encodeDocument(path, data))
  }
  return {
    documents: entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    dependencies: next.value.dependencies,
  }
}

export function skillDocuments(base: string) {
  const file = join(base, 'SKILL.md')
  const info = lstatSync(file)
  check(info.isFile() && info.size <= 128000, 'bad_skill', '请检查 SKILL.md。')
  return inspectSkill(base, readFileSync(file, 'utf8')).documents
}

// Every invocation must still match the version seen at admission. Do not
// resolve model-supplied paths against the filesystem.
export function pinnedDocument(folder: string, id: string, entries: Entry[], path: string) {
  const entry = entries.find((row) => row.path === path)
  check(entry, 'unknown_document', '未找到此版本技能的参考资料')
  try {
    let base = folder
    for (const segment of [id, ...entry.path.split('/').slice(0, -1)]) {
      if (!lstatSync(base).isDirectory()) throw Error()
      base = join(base, segment)
    }
    if (!lstatSync(base).isDirectory()) throw Error()
    const file = join(base, entry.path.split('/').at(-1)!)
    const info = lstatSync(file)
    if (!info.isFile() || info.size !== entry.bytes) throw Error()
    const data = readFileSync(file)
    if (digest(data) === entry.sha256) return encodeDocument(path, data)
  } catch {}
  throw new WorkError('stale_skill', '参考资料已更改，请在扩展中重新加载后确认技能版本')
}

export function saveSkill(folder: string, id: string, markdown: string, documents: SkillDocument[]) {
  const problem = documentsProblem(documents)
  check(!problem, 'bad_document', problem ?? '参考资料格式不正确', 422)
  const selection = skillSelection(markdown, documents)
  check(
    selection.paths.length === documents.length,
    'unlisted_file',
    '请只导入默认参考资料、正文引用的文件及其配套依赖。',
    422,
  )
  if (!existsSync(folder)) mkdirSync(folder, { mode: 0o700 })
  check(lstatSync(folder).isDirectory(), 'bad_folder', '技能目录无效')
  const dest = join(folder, id)
  check(
    !lstatSync(dest, { throwIfNoEntry: false }),
    'skill_exists',
    '已存在同名技能，请更换标识或在主机上编辑原文件',
  )
  const temp = mkdtempSync(join(folder, '.install-'))
  try {
    for (const { path, text } of [{ path: 'SKILL.md', text: markdown }, ...documents]) {
      const target = join(temp, path)
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      writeFileSync(target, fileData({ path, text }), { mode: 0o600, flag: 'wx', flush: true })
    }
    renameSync(temp, dest)
  } catch (e) {
    rmSync(temp, { recursive: true, force: true })
    throw e
  }
}
