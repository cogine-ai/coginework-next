import { opendir, lstat } from 'node:fs/promises'
import { setImmediate } from 'node:timers/promises'
import type { Root, WorkspaceLookup } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import { digest, type Store } from '../store.ts'
import { permitted, scoped, scanRoot, sourceBytes, pageStart } from './resources.ts'

const maxPage = 7200
const maxFile = 2 * 1024 * 1024
const pageBytes = 12 * 1024 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })
type Options = { path?: string; cursor?: string }
type Search = Options & { query: string; match?: 'identifier' | 'literal' }

// A model that supplies "." means the currently selected root. Only
// canonicalize that complete folder argument, never an individual file name.
const folderPath = (path = '') => (path === '.' || path === './' ? '' : path)

export function directoryPage(
  db: Store,
  rootId: string,
  args: Options & { search?: string; overview?: boolean },
) {
  const { search = '', cursor } = args
  const path = folderPath(args.path)
  const data = scanRoot(db, rootId, path, search, cursor)
  const overview = args.overview && !cursor && !search && data.total > 40
  let characters = 0
  // Each value can be sent back unchanged as a tool argument. Decorating
  // a path with a label makes it indistinguishable from a real file name.
  const files: string[] = []
  const directories: string[] = []
  for (const file of data.files) {
    const count = files.length + directories.length
    characters += JSON.stringify(file.path).length + 1
    if ((overview && count >= 8) || (characters > maxPage && count)) break
    if (file.folder) directories.push(file.path)
    else files.push(file.path)
  }
  const end = data.start + files.length + directories.length
  const next = end < data.total ? end + '.' + data.snapshot : undefined
  const lookup: WorkspaceLookup = {
    mode: 'names',
    rootId,
    path,
    query: search,
    snapshot: data.snapshot,
    start: data.start,
    end,
    total: data.total,
    searched: end - data.start,
    next,
  }
  return {
    lookup,
    text: JSON.stringify({
      total: data.total,
      start: data.start,
      end,
      files,
      directories,
      next,
      note: overview
        ? '本级目录概览，total 含子目录项。检索数量以 search_workspace 的正文覆盖范围为准，无需为计数翻阅目录。需要完整清单时传 cursor=next 的值。'
        : next
          ? '只列出部分文件名。用相同参数加 cursor=next 的值继续。'
          : '文件名已列完。子目录需另查。',
    }),
  }
}

// Do not persist an index or open a directory outside the selected scope.
// The manifest is metadata only. Its digest also catches edits to earlier
// pages. Limit per-call work and report any excluded part of a large tree.
async function manifest(root: Root, folder: string, signal?: AbortSignal) {
  const pending = [folder]
  const paths: string[] = []
  let unlisted = 0
  let entries = 0
  for (let i = 0; i < pending.length; i++) {
    signal?.throwIfAborted()
    if (i >= 1024 || entries >= 10000) {
      unlisted += pending.length - i
      break
    }
    const sub = pending[i]!
    try {
      const dir = await opendir(scoped(root, sub))
      for await (const entry of dir) {
        if (++entries > 10000) {
          unlisted++
          break
        }
        if (!permitted(entry.name)) continue
        const path = sub ? sub + '/' + entry.name : entry.name
        if (entry.isDirectory()) {
          if (path.split('/').length > 32) unlisted++
          else pending.push(path)
        } else if (entry.isFile()) paths.push(path)
      }
    } catch (error) {
      if (!i) throw error
      unlisted++
    }
  }
  paths.sort()
  const files: { path: string; size: number; stamp: string }[] = []
  // Bound concurrent metadata requests, including on network shares.
  for (let offset = 0; offset < paths.length; offset += 32) {
    signal?.throwIfAborted()
    files.push(
      ...(await Promise.all(
        paths.slice(offset, offset + 32).map(async (path) => {
          try {
            const stat = await lstat(scoped(root, path), { bigint: true })
            if (stat.isFile())
              return {
                path,
                size: Number(stat.size),
                stamp: stat.ino + '-' + stat.mtimeNs + '-' + stat.ctimeNs,
              }
          } catch {
            /* Count inaccessible entries on their page. */
          }
          return { path, size: -1, stamp: '' }
        }),
      )),
    )
  }
  return { files, unlisted }
}

// Keep the exact text and UTF-16 offset. The per-file viewer searches
// verbatim and an earlier, longer identifier may contain the same query.
function locate(text: string, needle: RegExp, identifier: boolean) {
  needle.lastIndex = 0
  for (;;) {
    const m = needle.exec(text)
    if (!m) return
    const at = m.index,
      end = at + m[0].length
    if (identifier && /[a-z0-9_-]/i.test((text[at - 1] ?? '') + (text[end] ?? ''))) continue
    const line = 1 + (text.slice(0, at).match(/\n/g)?.length ?? 0)
    const prefix =
      text
        .slice(Math.max(0, at - 32), at)
        .split(/\r?\n/)
        .at(-1) ?? ''
    const sample = prefix + (text.slice(at, end + 45).split(/\r?\n/)[0] ?? '')
    let ordinal = 0
    for (let i = 0; ordinal < 10000;) {
      const pos = text.indexOf(m[0], i)
      if (pos < 0 || pos >= at) break
      ordinal++
      i = pos + m[0].length
    }
    return { line, sample, offset: at, query: m[0], ordinal }
  }
}

export async function searchWorkspace(db: Store, rootId: string, args: Search, signal?: AbortSignal) {
  const { cursor } = args
  const path = folderPath(args.path)
  const query = args.query.trim()
  // Preserve substring search for ordinary words, partial prefixes and free
  // text. Complete codes otherwise produce pages of unrelated longer IDs.
  const code = /^(?=.*[a-z])(?=.*\d)[a-z0-9]+(?:[-_][a-z0-9]+)+$/i.test(query)
  const match = args.match ?? (code ? 'identifier' : 'literal')
  check(query && !/[\0\n\r]/.test(query), 'bad_query', '请提供非空的单行检索词。')
  const needle = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const inventory = await manifest(db.require('roots', rootId), path, signal)
  const { files, unlisted } = inventory
  const total = files.length
  const snapshot = digest(JSON.stringify([rootId, path, query, match, files, unlisted])).slice(0, 16)
  const start = pageStart(cursor, snapshot, total)
  let end = start,
    bytes = 0,
    characters = 0,
    searched = 0
  const skipped = { binary: 0, oversize: 0, unreadable: 0, unlisted }
  const hits: NonNullable<WorkspaceLookup['hits']> = []
  const matches: { path: string; line: number; sample: string }[] = []
  while (end < total && end - start < 512 && matches.length < 24) {
    if (end % 12 === 0) await setImmediate()
    signal?.throwIfAborted()
    const file = files[end]!
    if (file.size < 0) {
      skipped.unreadable++
      end++
      continue
    }
    if (file.size > maxFile) {
      skipped.oversize++
      end++
      continue
    }
    if (bytes + file.size > pageBytes) break
    let data: Buffer
    try {
      data = sourceBytes(db, rootId, file.path, maxFile)
    } catch {
      skipped.unreadable++
      end++
      continue
    }
    bytes += data.length
    let text: string
    try {
      if (data.includes(0)) {
        skipped.binary++
        end++
        continue
      }
      text = decoder.decode(data)
    } catch {
      skipped.binary++
      end++
      continue
    }
    const found = locate(text, needle, match === 'identifier')
    if (found) {
      const row = { path: file.path, line: found.line, sample: found.sample }
      characters += JSON.stringify(row).length + 1
      if (characters > maxPage && matches.length) break
      hits.push({
        path: file.path,
        line: found.line,
        hash: digest(data),
        query: found.query,
        ordinal: found.ordinal,
        offset: found.offset,
      })
      matches.push(row)
    }
    searched++
    end++
  }
  const next = end < total ? end + '.' + snapshot : undefined
  const lookup: WorkspaceLookup = {
    mode: 'body',
    match,
    rootId,
    path,
    query,
    start,
    end,
    total,
    snapshot,
    searched,
    skipped,
    hits,
    next,
  }
  const limited = Object.values(skipped).some((n) => n > 0)
  return {
    lookup,
    text: JSON.stringify({
      query,
      match,
      total,
      start,
      end,
      searched,
      matched: matches.length,
      skipped,
      next,
      matches,
      scope:
        '本页仅搜普通 UTF-8 文本，每份取首处，位置从第 1 行算。跳过隐藏项、链接、依赖目录和超过 2 MB 的文件。命中只是线索，请读取相应原文再作答。',
      note: next
        ? '尚有文件未搜索。原参数加 cursor=next 的值继续。'
        : limited
          ? '部分内容未检索，请说明范围。'
          : start === 0
            ? '已检索 ' +
              searched +
              ' 份，命中 ' +
              matches.length +
              ' 份，已到末页。total 是此范围的文件总数，无需另列目录计数。'
            : '已到末页，共 ' +
              total +
              ' 份文件。本页检索 ' +
              searched +
              ' 份，命中 ' +
              matches.length +
              ' 份。合计以各页 searched 为准，无需另列目录计数。',
    }),
  }
}
