import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Artifact, Resource, Turn } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import { describeResource, maxResourceBytes, stash } from '../files/resources.ts'
import { linkFile } from '../files/artifacts.ts'
import { type Store, digest, stable } from '../store.ts'
import type { Snapshot } from './source.ts'

const entry = z.object({
  references: z.array(z.string().min(1)).min(1),
  source_platform: z.enum(['windows', 'posix']),
  source_path: z.string(),
  display_name: z.string().optional(),
  workspace_path: z.string(),
  status: z.literal('captured'),
  size: z.number().int().nonnegative().max(maxResourceBytes),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
type Captured = z.infer<typeof entry>
const manifest = z.object({ schema: z.literal(1), entries: z.array(z.unknown()) })
const reserved =
  /^(?:sessions|dialog|tool_results|display|skills|workspaces|agent\.json|config\.json|chats\.json|jobs\.json|skill\.json|history\.db.*|runtime-preferences\.json|extensions\.json|models\.json|(?:PROFILE|SOUL|MEMORY|AGENTS)\.md)$/i

// A reference (including a Windows path from a different PC) is only a lookup
// key. Never try the original path or follow a network URL or a file:// URI.
function indexOf(folder: Snapshot) {
  const byKey = new Map<string, Captured | null>()
  let raw: unknown
  try {
    raw = folder.json('media', '.backup-resources', 'index.json')
  } catch {
    return byKey
  }
  const parsed = manifest.safeParse(raw)
  if (!parsed.success) return byKey
  for (const value of parsed.data.entries) {
    const result = entry.safeParse(value)
    const refs = (value as { references?: unknown } | null)?.references
    if (!Array.isArray(refs)) continue
    for (const ref of refs) {
      if (typeof ref !== 'string' || !ref) continue
      byKey.set(ref, byKey.has(ref) || !result.success ? null : result.data)
    }
  }
  return byKey
}

export function indexedCopies(folder: Snapshot) {
  const paths = new Set<string>()
  for (const file of indexOf(folder).values()) {
    if (!file) continue
    try {
      checkedPath(file)
      paths.add(file.workspace_path)
    } catch {}
  }
  return paths
}
function checkedPath(file: Captured) {
  const parts = file.workspace_path.split('/')
  const managed = parts.length === 4 && parts.slice(0, 3).join('/') === 'media/.backup-resources/files'
  check(
    !reserved.test(parts[0]!) &&
      parts.every((p, i) => p && !/[\\:\0]/.test(p) && (!p.startsWith('.') || (managed && i === 1))),
    'bad_location',
    '原件位置不可用',
  )
  return parts
}
function verifiedBytes(folder: Snapshot, file: Captured) {
  const parts = checkedPath(file)
  const path = folder.path(...parts)
  check(path, 'missing', '备份内缺少附件')
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const info = fstatSync(fd)
    check(
      info.isFile() && info.size === file.size && info.nlink === 1,
      'invalid_file',
      '备份附件类型或长度不符',
    )
    const bytes = readFileSync(fd)
    check(
      bytes.length === file.size && digest(bytes) === file.sha256,
      'checksum',
      '旧附件内容校验未通过',
    )
    return bytes
  } finally {
    closeSync(fd)
  }
}
export type Linked = { ref: Resource; input: boolean; turnId: string; read: () => Buffer }
export type Block = {
  type?: string
  file_url?: unknown
  image_url?: unknown
  video_url?: unknown
  data?: unknown
  file_name?: unknown
  filename?: unknown
}
const valueOf = (b: Block) =>
  b.type === 'file'
    ? b.file_url
    : b.type === 'image'
      ? b.image_url
      : b.type === 'video'
        ? b.video_url
        : b.data
function label(block: Block, target: Captured) {
  for (const alias of [
    block.file_name,
    block.filename,
    target.display_name,
    target.source_path,
    target.workspace_path,
  ]) {
    if (typeof alias !== 'string') continue
    const name = alias.split(/[\\/]/).at(-1)?.trim()
    if (name) return name.replace(/^(?:paired_[a-f0-9]{64}|[a-f0-9]{32})_/, '')
  }
  return '旧附件'
}

export function backupResources(folder: Snapshot) {
  let index: Map<string, Captured | null> | undefined
  const cache = new Map<string, Resource>()
  return (block: Block, turnId: string, input: boolean): Linked | undefined => {
    const ref = valueOf(block)
    if (typeof ref !== 'string' || !ref || /^(?:https?|data):/i.test(ref)) return
    index ??= indexOf(folder)
    const found = index.get(ref)
    if (!found) return
    const name = label(block, found)
    const key = stable([name, found.workspace_path, found.sha256, found.size])
    const read = () => verifiedBytes(folder, found)
    try {
      const resource = cache.get(key) ?? describeResource(name, read())
      cache.set(key, resource)
      return { ref: resource, turnId, input, read }
    } catch {
      return
    }
  }
}

function kindOf(file: Resource): Artifact['kind'] {
  if (file.mime.startsWith('image/')) return 'image'
  if (file.mime.startsWith('video/')) return 'video'
  if (file.mime === 'text/markdown') return 'markdown'
  if (file.mime.startsWith('text/')) return 'text'
  return 'file'
}

export function importResources(db: Store, turns: Turn[], files: Linked[]) {
  const byTurn = new Map(turns.map((t) => [t.id, t]))
  for (const file of files) {
    const turn = byTurn.get(file.turnId)!
    const { ref } = file
    if (!db.get('resources', ref.id)) {
      const stored = stash(db, ref.name, file.read())
      check(stored.id === ref.id, 'changed_file', '导入期间旧附件发生变化')
      db.put('resources', stored)
    }
    linkFile(db, turn.taskId, ref, !file.input)
    if (file.input) continue
    const id = digest(stable(['imported', turn.taskId, turn.id, ref.id]))
    if (db.get('artifacts', id)) continue
    const created = turn.finished ?? turn.created
    db.put(
      'artifacts',
      {
        id,
        taskId: turn.taskId,
        name: ref.name,
        kind: kindOf(ref),
        notes: [],
        version: 1,
        editions: [{ version: 1, turnId: turn.id, resource: ref, created, attempt: 1, revision: 0 }],
      },
      turn.taskId,
      '',
      created,
    )
  }
}
