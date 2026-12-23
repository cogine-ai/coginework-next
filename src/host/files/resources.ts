import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  mkdirSync,
  readFileSync,
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  realpathSync,
  writeFileSync,
  renameSync,
  readdirSync,
  existsSync,
  constants,
} from 'node:fs'
import { Store, digest, key, stable } from '../store.ts'
import { check } from '../errors.ts'
import type { Resource, Root } from '../../protocol/views.ts'

export const maxResourceBytes = 30 * 1024 * 1024
const types: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.zip': 'application/zip',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.xml': 'text/xml',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.ts': 'text/plain',
  '.py': 'text/plain',
  '.log': 'text/plain',
  '.yaml': 'text/plain',
  '.yml': 'text/plain',
}
export function validName(value: string) {
  const name = value.normalize('NFC').trim()
  check(
    !/[\\/\u0000-\u001F\u007F]/.test(name) &&
      name.length > 0 &&
      Buffer.byteLength(name) <= 240 &&
      !['.', '..'].includes(name),
    'bad_filename',
    '请使用有效文件名',
    400,
  )
  return name
}
function mimeOf(name: string, bytes: Uint8Array) {
  const known = types[extname(name).toLowerCase()]
  const b = Buffer.from(bytes.subarray(0, 4000))
  if (known?.startsWith('image/')) {
    const valid =
      known === 'image/png'
        ? b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
        : known === 'image/jpeg'
          ? b[0] === 255 && b[1] === 216 && b[2] === 255
          : known === 'image/webp'
            ? b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
            : /^GIF8[79]a/.test(b.toString('ascii', 0, 6))
    check(valid, 'bad_image', '图片格式和文件名不匹配', 400)
  }
  return known ?? (b.includes(0) ? 'application/octet-stream' : 'text/plain')
}
export function blobPath(db: Store, hash: string) {
  return join(db.root, 'blobs', hash.slice(0, 2), hash)
}
export function describeResource(
  name: string,
  bytes: Uint8Array,
  origin?: { rootId: string; path: string },
): Resource {
  name = validName(name)
  check(bytes.length <= maxResourceBytes, 'too_large', '单个文件最多 30 MB', 413)
  const hash = digest(bytes)
  const id = digest(stable([name, origin ?? null, hash]))
  const mime = mimeOf(name, bytes)
  return { id, name, size: bytes.length, mime, hash, ...origin }
}
/** File content is immutable. A crash before metadata commit can leave only an unreferenced blob. */
export function stash(
  db: Store,
  name: string,
  bytes: Uint8Array,
  origin?: { rootId: string; path: string },
): Resource {
  const ref = describeResource(name, bytes, origin)
  const { hash } = ref
  const target = blobPath(db, hash)
  if (!existsSync(target)) {
    mkdirSync(join(db.root, 'blobs', hash.slice(0, 2)), { recursive: true, mode: 0o700 })
    const temp = target + '.' + key()
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, target)
  }
  return ref
}
export function attach(
  db: Store,
  name: string,
  bytes: Uint8Array,
  origin?: { rootId: string; path: string },
) {
  const row = stash(db, name, bytes, origin)
  return db.get('resources', row.id) ?? db.write(() => db.put('resources', row, origin?.rootId))
}
export function readResource(db: Store, ref: Resource) {
  const path = blobPath(db, ref.hash)
  check(existsSync(path), 'missing_blob', '原件已丢失，请从备份恢复', 410)
  const bytes = readFileSync(path)
  check(
    bytes.length === ref.size && digest(bytes) === ref.hash,
    'corrupt_file',
    '文件内容已改变，请核对原件',
    410,
  )
  return bytes
}
/** Root registration is available only on the host machine, including its native directory chooser. */
export function connectRoot(db: Store, folder: string) {
  check(isAbsolute(folder) && existsSync(folder), 'missing_directory', '请选择本机现有目录', 400)
  const path = realpathSync.native(folder)
  check(
    lstatSync(path).isDirectory() && !within(path, db.root) && !within(db.root, path),
    'unsafe_root',
    '请选择与应用数据分开的工作目录',
    400,
  )
  const id = digest(path)
  return db.get('roots', id) ?? db.write(() => db.put('roots', { id, path, name: basename(path) }))
}
function within(root: string, file: string) {
  const rel = relative(root, file)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}
export const permitted = (name: string) =>
  !name.startsWith('.') && !['node_modules', '__pycache__'].includes(name) && !/[\\:\0]/.test(name)
export function scoped(root: Root, local: string) {
  check(
    !isAbsolute(local) && (!local || local.split('/').every((v) => v && permitted(v))),
    'bad_path',
    '请使用工作目录内的相对路径',
    400,
  )
  let file = root.path
  check(
    existsSync(file) && realpathSync.native(file) === root.path,
    'missing_directory',
    '目录已改变，请重新连接',
    410,
  )
  for (const component of local ? local.split('/') : []) {
    file = resolve(file, component)
    check(
      existsSync(file) && !lstatSync(file).isSymbolicLink() && within(root.path, file),
      'missing_file',
      '文件已移动或路径不可访问',
      404,
    )
  }
  check(within(root.path, realpathSync.native(file)), 'bad_path', '路径不属于所选目录', 400)
  return file
}
// Cursors bind both the filter and ordering. Adding or renaming a file
// between requests must not silently skip a row or count it twice.
export function pageStart(cursor: string | undefined, snapshot: string, total: number) {
  if (!cursor) return 0
  const [pos, token, ...tail] = cursor.split('.')
  const n = Number(pos)
  check(
    !tail.length && token === snapshot && Number.isSafeInteger(n) && n > 0 && n < total,
    'changed_listing',
    '文件、查询条件或目录已有变化，请从第一页重新查找。',
  )
  return n
}
export function scanRoot(db: Store, rootId: string, folder: string, search = '', cursor?: string) {
  const root = db.require('roots', rootId)
  const dir = scoped(root, folder)
  check(lstatSync(dir).isDirectory(), 'not_directory', '请选择目录', 400)
  const q = search.toLowerCase()
  const files = readdirSync(dir, { withFileTypes: true })
    .filter(
      (f) => permitted(f.name) && (f.isFile() || f.isDirectory()) && f.name.toLowerCase().includes(q),
    )
    .map((f) => ({
      name: f.name,
      path: folder ? folder + '/' + f.name : f.name,
      folder: f.isDirectory(),
      rootId,
    }))
    .sort(
      (a, b) =>
        Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }),
    )
  const snapshot = digest(
    JSON.stringify([rootId, folder, q, files.map((f) => [f.name, f.folder])]),
  ).slice(0, 16)
  const start = pageStart(cursor, snapshot, files.length)
  const end = start + 300
  return {
    files: files.slice(start, end),
    more: files.length > end,
    start,
    total: files.length,
    snapshot,
    next: files.length > end ? end + '.' + snapshot : undefined,
  }
}
export function sourceBytes(db: Store, rootId: string, path: string, limit = maxResourceBytes) {
  const root = db.require('roots', rootId)
  const file = scoped(root, path)
  check(lstatSync(file).isFile(), 'not_file', '请选择普通文件', 400)
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = fstatSync(fd)
    check(
      stat.isFile() && stat.size <= Math.min(limit, maxResourceBytes),
      'too_large',
      '请选择 30 MB 以内的文件',
      413,
    )
    const content = readFileSync(fd)
    const after = fstatSync(fd)
    check(
      stat.size === content.byteLength && stat.mtimeMs === after.mtimeMs,
      'changed_file',
      '读取期间文件有更新，请重新添加',
    )
    return content
  } finally {
    closeSync(fd)
  }
}
export function capture(db: Store, rootId: string, path: string) {
  return attach(db, basename(path), sourceBytes(db, rootId, path), { rootId, path })
}
