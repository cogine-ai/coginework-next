import { existsSync, lstatSync } from 'node:fs'
import { join, basename } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { createTwoFilesPatch } from 'diff'
import type { WorkspaceInterval } from '../../protocol/changes.ts'
import type { Work, Job } from '../work.ts'
import { digest, type Store } from '../store.ts'
import { permitted, scoped, sourceBytes, stash } from './resources.ts'
import { changes, git, inGit } from './git.ts'

const maxBytes = 240_000,
  maxPaths = 64
type File = { path: string; body?: string | null }
type Point = {
  rootId: string
  name: string
  head: string
  files: File[]
  limited: boolean
  truncated?: boolean
}
export type Baseline = { id: string; attempt: number; points: Point[] }
function plain(bytes: Buffer) {
  if (bytes.byteLength <= maxBytes && !bytes.includes(0) && isUtf8(bytes)) return bytes.toString()
}

// A boundary is HEAD plus a bounded overlay of *actual* dirty contents. No
// temporary commit, staging, checkout, index lock or worktree mutation.
async function snapshot(db: Store, rootId: string): Promise<Point> {
  const root = db.require('roots', rootId)
  const point: Point = { name: root.name, rootId, head: '', files: [], limited: false }
  try {
    const status = await changes(db, rootId)
    point.head = status.head
    const paths = new Set(status.files.map((f) => f.path))
    point.truncated = status.more || paths.size > maxPaths
    point.limited = point.truncated || status.omitted > 0
    let total = 0
    for (const path of [...paths].slice(0, maxPaths)) {
      let body: string | null | undefined
      try {
        const file = scoped(root, path)
        const stat = lstatSync(file)
        if (stat.isFile() && stat.size <= maxBytes && (total += stat.size) <= 1_500_000)
          body = plain(sourceBytes(db, rootId, path))
      } catch {
        if (
          status.files.some((f) => f.path === path && f.status === 'D') &&
          !existsSync(join(root.path, path))
        )
          body = null
      }
      if (body === undefined) point.limited = true
      point.files.push({ path, body })
    }
  } catch {
    point.limited = true
  }
  return point
}
const commit = (s: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)
async function at(cwd: string, p: Point, path: string) {
  const changed = p.files.find((f) => f.path === path)
  if (changed) return changed.body
  if (p.truncated) return
  if (p.head === '(initial)') return null
  if (!commit(p.head)) return
  const record = (await git(cwd, ['ls-tree', '-z', p.head, '--', path])).toString()
  if (!record) return null
  const entry = /^100[0-7]{3} blob ([a-f0-9]+)\t([^\0]+)\0$/.exec(record)
  if (!entry || entry[2] !== path) return
  return plain(await git(cwd, ['cat-file', 'blob', entry[1]!], maxBytes))
}
export async function startInterval(work: Work, job: Job) {
  const { db } = work
  const saved = db.get('workspaces', job.turnId)
  if (saved?.attempt === job.attempt) return saved
  const t = work.current(job)
  if (!t || t.status === 'stopping' || !db.get('plans', job.turnId)?.authorized) return
  const roots = db
    .require('tasks', job.taskId)
    .roots.filter((id) => inGit(db.require('roots', id).path))
  if (!roots.length) return
  const points = await Promise.all(roots.map((id) => snapshot(db, id)))
  const row = { id: job.turnId, attempt: job.attempt, points }
  if (work.current(job)) db.write(() => db.put('workspaces', row, job.taskId))
  return row
}

export async function finishInterval(db: Store, baseline: Baseline) {
  const intervals: WorkspaceInterval[] = []
  for (const before of baseline.points) {
    const { rootId, name } = before
    const result: WorkspaceInterval = {
      rootId,
      name,
      before: before.head,
      after: '',
      limited: before.limited,
      files: [],
    }
    try {
      const cwd = scoped(db.require('roots', rootId), '')
      const after = await snapshot(db, rootId)
      result.after = after.head
      result.limited ||= after.limited
      if (!before.head || !after.head) {
        result.limited = true
        continue
      }
      const paths = new Set([...before.files, ...after.files].map((f) => f.path))
      if (before.head !== after.head) {
        if (commit(before.head) && commit(after.head)) {
          const moved = await git(cwd, [
            'diff',
            '--name-only',
            '--relative',
            '--no-ext-diff',
            '--no-textconv',
            '--no-renames',
            '--ignore-submodules=all',
            '-z',
            before.head,
            after.head,
            '--',
            '.',
          ])
          for (const path of moved.toString().split('\0')) {
            if (!path) continue
            if (path.split('/').every((p) => p && permitted(p)) && !/[\x00-\x1f\x7f\ufffd]/.test(path))
              paths.add(path)
            else result.limited = true
          }
        } else result.limited = true
      }
      if (paths.size > maxPaths) result.limited = true
      const moved = new Map<string, { added: string[]; removed: string[] }>()
      let retained = 0
      for (const path of [...paths].slice(0, maxPaths)) {
        try {
          const [left, right] = await Promise.all([at(cwd, before, path), at(cwd, after, path)])
          if (left !== undefined && right !== undefined) {
            if (left === right) continue
            const body = createTwoFilesPatch(
              left === null ? '/dev/null' : 'a/' + path,
              right === null ? '/dev/null' : 'b/' + path,
              left ?? '',
              right ?? '',
              '',
              '',
              { context: 3, timeout: 60, maxEditLength: 4000 },
            )
            if (body && Buffer.byteLength(body) <= 480_000) {
              const patch = stash(
                db,
                '本轮变更-' + (result.files.length + 1) + '.diff',
                Buffer.from(body),
              )
              const status = left === null ? 'added' : right === null ? 'removed' : 'modified'
              if (status !== 'modified') {
                const hash = digest(left ?? right ?? '')
                const pair = moved.get(hash) ?? { added: [], removed: [] }
                pair[status].push(path)
                moved.set(hash, pair)
              }
              let beforeFile: import('../../protocol/views.ts').Resource | undefined
              if (left !== null && left.length) {
                if (retained + Buffer.byteLength(left) <= 1500000) {
                  try {
                    beforeFile = stash(db, basename(path), Buffer.from(left))
                    retained += beforeFile.size
                  } catch {
                    result.limited = true
                  }
                } else result.limited = true
              }
              result.files.push({
                path,
                patch,
                beforeFile,
                status,
              })
              continue
            }
          }
        } catch {
          /* Omit unreadable content without failing delivery. */
        }
        result.limited = true
        result.files.push({ path, status: 'unavailable' })
      }
      // Equal bytes are a useful clue for a rename, never proof of authorship.
      for (const { added, removed } of moved.values())
        if (added.length === 1 && removed.length === 1) {
          for (const f of result.files) {
            if (f.path === added[0]) f.counterpart = removed[0]
            if (f.path === removed[0]) f.counterpart = added[0]
          }
        }
    } catch {
      result.limited = true
    } finally {
      if (result.files.length || result.limited || result.before !== result.after)
        intervals.push(result)
    }
  }
  return intervals.length ? intervals : undefined
}
