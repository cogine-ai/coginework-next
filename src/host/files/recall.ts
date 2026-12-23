import { lstatSync, renameSync, readFileSync, type Stats } from 'node:fs'
import { join } from 'node:path'
import type { Publication } from '../../protocol/views.ts'
import type { ActionOf } from '../../protocol/commands.ts'
import { digest, key, stable, type Store } from '../store.ts'
import { check, WorkError } from '../errors.ts'
import { indexEntry } from './git.ts'
import { readResource, scoped, sourceBytes } from './resources.ts'

export function identity(s: Stats) {
  return { dev: s.dev, ino: s.ino, birth: s.birthtimeMs, modified: s.mtimeMs, mode: s.mode }
}

function owned(row: Publication, s: Stats) {
  return (
    !!row.createdFile &&
    !!s.ino &&
    s.isFile() &&
    s.nlink === 1 &&
    stable(identity(s)) === stable(row.createdFile)
  )
}

// Only the new inode linked by this host can go back to storage. An
// existing equal copy, staged file or replacement is somebody else's.
export function recallPreview(db: Store, row: Publication, settling = false) {
  if (
    row.original ||
    row.state !== 'saved' ||
    !row.createdFile ||
    (!settling && row.recall && row.recall.state !== 'failed')
  )
    return
  const task = db.require('tasks', row.taskId)
  if (task.archived || task.active || task.legacy) return
  const source = db.require('resources', row.resourceId)
  const file = scoped(db.require('roots', row.rootId), row.path)
  const now = lstatSync(file)
  if (!owned(row, now) || now.dev !== lstatSync(db.root).dev) return
  const index = indexEntry(file)
  if (index && index !== 'untracked') return
  const token = digest(stable([row.id, row.createdFile, index, source.hash, row.rootId, row.path]))
  return { token, size: source.size, hash: source.hash }
}

function validate(db: Store, row: Publication, preview: string, settling = false) {
  const stale = '仅可收回由本次新建、未暂存且仍为原样的副本。请重新核对。'
  const source = db.require('resources', row.resourceId)
  readResource(db, source)
  check(
    recallPreview(db, row, settling)?.token === preview &&
      digest(sourceBytes(db, row.rootId, row.path)) === source.hash,
    'stale_preview',
    stale,
  )
  const file = scoped(db.require('roots', row.rootId), row.path)
  check(owned(row, lstatSync(file)), 'stale_preview', stale)
  return file
}
export function requestRecall(db: Store, a: ActionOf<'artifact.recall'>) {
  const row = db.require('publications', a.publicationId)
  check(
    row.taskId === a.taskId && row.createdFile && !row.original,
    'wrong_task',
    '请检查本任务的保存记录。',
  )
  validate(db, row, a.preview)
  row.recall = { id: key(), state: 'pending', preview: a.preview }
  db.put('publications', row, row.artifactId, row.state)
  return { taskId: row.taskId, publicationId: row.id }
}

// One same-volume rename retains the entire file, even if a writer races
// the last check. No unlink, index update, auto-retry or worktree reset.
export function settleRecall(db: Store, row: Publication, recovering: boolean) {
  const op = row.recall!
  const retained = join(db.root, 'recalled-' + op.id)
  try {
    if (!recovering) {
      check(!lstatSync(retained, { throwIfNoEntry: false }), 'occupied', '保存位置不可用。')
      renameSync(validate(db, row, op.preview, true), retained)
    }
    const moved = lstatSync(retained, { throwIfNoEntry: false })
    if (!moved) {
      op.state = 'failed'
      op.message = '上次收回未完成，未重试。请重新核对。'
    } else if (
      owned(row, moved) &&
      digest(readFileSync(retained)) === db.require('resources', row.resourceId).hash
    ) {
      op.state = 'stored'
      op.message = '已收回此副本，工作台保留原版。需要时可另存。'
    } else {
      op.state = 'unknown'
      op.message = '收回时发现文件变化，已保留现场文件，请核对 ' + retained
    }
  } catch (e) {
    op.state = 'unknown'
    op.message = '未能确认收回结果，请核对工作目录。'
    try {
      if (!lstatSync(retained, { throwIfNoEntry: false })) {
        op.state = 'failed'
        op.message = e instanceof WorkError ? e.message : '未收回。请核对文件和存储空间。'
      } else op.message += ' 已保留文件 ' + retained
    } catch {}
  }
  db.write(
    () => db.put('publications', row, row.artifactId, row.state),
    () => row.taskId,
  )
}
