import { createWriteStream, lstatSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { crc32 } from 'node:zlib'
import { openPromise, type Entry, type ZipFile } from 'yauzl'
import { check, WorkError } from '../errors.ts'
import { disjoint, Snapshot } from './source.ts'
import { indexedCopies } from './attachments.ts'
import { importCopy, type ImportOptions } from './import.ts'

const index = 'media/.backup-resources/index.json'
const MiB = 1024 * 1024
const profile = /^(?:agent|skill|jobs|chats)\.json$/
const memory = /^(?:AGENTS|SOUL|PROFILE|MEMORY)\.md$/
const projection =
  /^(?:display\/[^/]+\.json|sessions\/(?:[^/]+\/)?[^/]+\.(?:json(?:\.redirect)?|rollout\.jsonl)|skills?\/[^/]+\/SKILL\.md)$/
const safe = (component: string) =>
  component &&
  component.length <= 255 &&
  !/[<>:"|?*\\\x00-\x1f]/.test(component) &&
  !/[. ]$/.test(component) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(component)

// Read only known workspace records. Never unpack configuration, passwords,
// executable plugins or arbitrary exports into a host's data directory.
async function extract(zip: ZipFile, folder: string, withMemory: boolean) {
  check(zip.entryCount <= 150000, 'archive_limit', '备份条目过多，请按助手分开导出。', 413)
  const groups = new Map<string, Map<string, Entry>>()
  const seen = new Set<string>()
  for await (const entry of zip.eachEntry()) {
    if (!entry.fileName.startsWith('data/workspaces/') || entry.fileName.endsWith('/')) continue
    const path = entry.fileName.slice('data/workspaces/'.length)
    const parts = path.split('/')
    const agent = parts.shift()
    if (!agent || !safe(agent) || !parts.length || !parts.every(safe)) continue
    const canonical = path.normalize('NFC').toLowerCase()
    check(!seen.has(canonical), 'duplicate_path', '备份内存在重复路径，无法确定原件。')
    seen.add(canonical)
    const files = groups.get(agent) ?? new Map<string, Entry>()
    files.set(parts.join('/'), entry)
    groups.set(agent, files)
  }
  check(groups.size, 'archive_empty', '未在 ZIP 中找到旧版 CogineWork 的 data/workspaces 目录。', 422)
  let budget = 1024 * MiB
  for (const [agent, files] of groups) {
    const dest = join(folder, 'workspaces', agent)
    const copy = async (path: string, entry: Entry) => {
      const type = (entry.externalFileAttributes >>> 16) & 0o170000
      check(
        !entry.isEncrypted() && (!type || type === 0o100000),
        'archive_file',
        '请使用未加密、只含普通文件的备份。',
        422,
      )
      budget -= entry.uncompressedSize
      check(
        Number.isSafeInteger(entry.uncompressedSize) &&
          entry.uncompressedSize <= 64 * MiB &&
          budget >= 0,
        'archive_limit',
        '导入内容过大，请分批导出助手或使用目录副本。',
        413,
      )
      const target = join(dest, ...path.split('/'))
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      let bytes = 0,
        checksum = 0
      await pipeline(
        await zip.openReadStreamPromise(entry),
        new Transform({
          transform(chunk: Buffer, _encoding, done) {
            bytes += chunk.length
            if (bytes > entry.uncompressedSize) return done(new Error('size mismatch'))
            checksum = crc32(chunk, checksum)
            done(null, chunk)
          },
        }),
        createWriteStream(target, { mode: 0o600, flags: 'wx' }),
      )
      check(
        checksum === entry.crc32 && bytes === entry.uncompressedSize,
        'archive_bad',
        '备份内容校验未通过，请使用完整副本。',
        422,
      )
    }
    for (const [path, entry] of files) {
      if (
        profile.test(path) ||
        projection.test(path) ||
        path === index ||
        (withMemory && memory.test(path))
      )
        await copy(path, entry)
    }
    if (files.has(index)) {
      for (const path of indexedCopies(new Snapshot(dest))) {
        const entry = files.get(path)
        if (entry) await copy(path, entry)
      }
    }
  }
}

export async function unpackArchive(archive: string, folder: string, withMemory = false) {
  let zip: ZipFile | undefined
  try {
    zip = await openPromise(archive, {
      autoClose: false,
      strictFileNames: true,
      validateEntrySizes: true,
    })
    await extract(zip, folder, withMemory)
  } catch (error) {
    if (error instanceof WorkError) throw error
    throw new WorkError('archive_invalid', '无法读取 ZIP，请检查备份是否完整、是否包含异常路径。', 422)
  } finally {
    zip?.close()
  }
}
export async function importLegacy(options: ImportOptions) {
  if (lstatSync(options.from).isDirectory()) return importCopy(options)
  disjoint(options.from, options.root)
  const path = await mkdtemp(join(tmpdir(), 'cw-import-'))
  try {
    await unpackArchive(options.from, path, options.withMemory)
    return importCopy({ ...options, from: path })
  } finally {
    await rm(path, { recursive: true, force: true, maxRetries: 3 })
  }
}
