import { join, extname } from 'node:path'
import { open, readFile, lstat, link, unlink, copyFile, constants } from 'node:fs/promises'
import type { ActionOf } from '../../protocol/commands.ts'
import type { Publication, PublicationCheck, Resource } from '../../protocol/views.ts'
import { digest, key, type Store } from '../store.ts'
import { check, WorkError } from '../errors.ts'
import type { Work } from '../work.ts'
import { requireCurrent } from './inputs.ts'
import { installOriginal, reconcileOriginal, settleOriginalGroup } from './original.ts'
import { identity, recallPreview, settleRecall } from './recall.ts'
import { packProject } from './projects.ts'
import { needsBundle, projectName } from '../../protocol/project.ts'
import { validName, scoped, blobPath, stash } from './resources.ts'

function destination(db: Store, rootId: string, path: string, source: Resource) {
  const parts = path.split('/')
  const name = validName(parts.pop()!)
  check(
    !name.startsWith('.') &&
      !/[<>:"|?*]|[. ]$/.test(name) &&
      !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name),
    'bad_filename',
    '请换一个常用文件名',
  )
  check(
    extname(source.name).toLowerCase() === extname(name).toLowerCase(),
    'extension',
    '请保留原文件的扩展名',
  )
  const folder = parts.join('/')
  check(!path.startsWith('/') && parts.every(Boolean), 'bad_path', '请选择工作目录内的相对路径')
  const directory = scoped(db.require('roots', rootId), folder)
  return { directory, path: folder ? folder + '/' + name : name, file: join(directory, name) }
}

/** Called inside the command transaction. A receipt always refers to one immutable edition. */
export function requestPublication(db: Store, a: ActionOf<'artifact.publish'>) {
  const artifact = db.require('artifacts', a.artifactId)
  const edition = artifact.editions.find((e) => e.version === a.version)
  check(artifact.taskId === a.taskId && edition, 'missing_edition', '请检查成果及其版本')
  requireCurrent(db, edition.inputs, a.taskId)
  const source = needsBundle(artifact, edition)
    ? stash(db, projectName(artifact, edition), packProject(db, artifact.id, a.version))
    : edition.resource
  const { path } = destination(db, a.rootId, a.path, source)
  if (source !== edition.resource && !db.get('resources', source.id)) db.put('resources', source)
  const id = key()
  db.put(
    'publications',
    {
      id,
      taskId: a.taskId,
      artifactId: a.artifactId,
      version: a.version,
      rootId: a.rootId,
      path,
      resourceId: source.id,
      state: 'writing',
      created: Date.now(),
    },
    a.artifactId,
    'writing',
  )
  return { taskId: a.taskId, publicationId: id }
}
export async function inspectPublication(db: Store, id: string): Promise<PublicationCheck> {
  const record = db.require('publications', id)
  const source = db.require('resources', record.resourceId)
  try {
    const file = scoped(db.require('roots', record.rootId), record.path)
    const stat = await lstat(file)
    if (!stat.isFile()) return { record, current: 'unavailable' }
    if (stat.size !== source.size) return { record, current: 'changed', file }
    const fd = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const before = await fd.stat()
      if (!before.isFile() || before.size !== source.size) return { record, current: 'changed', file }
      const hash = digest(await fd.readFile())
      const after = await lstat(file)
      if (
        after.ino !== before.ino ||
        after.dev !== before.dev ||
        after.mtimeMs !== before.mtimeMs ||
        !after.isFile()
      )
        return { record, current: 'unavailable' }
      if (hash !== source.hash) return { record, current: 'changed', file }
      let recall: PublicationCheck['recall']
      try {
        recall = recallPreview(db, record)
      } catch {
        /* A copy can still be read if Git is unavailable. */
      }
      return { record, current: 'matching', file, ...(recall ? { recall } : {}) }
    } finally {
      await fd.close()
    }
  } catch {
    return { record, current: 'unavailable' }
  }
}

async function install(db: Store, row: Publication) {
  const source = db.require('resources', row.resourceId)
  const data = await readFile(blobPath(db, source.hash))
  check(
    data.length === source.size && digest(data) === source.hash,
    'corrupt_file',
    '原件校验不符，请从备份恢复',
  )
  const { directory, file } = destination(db, row.rootId, row.path, source)
  const tmp = join(directory, '.cw-' + key() + '.tmp')
  const fd = await open(tmp, 'wx', 0o600)
  try {
    try {
      await fd.writeFile(data)
      await fd.sync()
      row.createdFile = identity(await fd.stat())
    } finally {
      await fd.close()
    }
    requireCurrent(
      db,
      db.require('artifacts', row.artifactId).editions.find((e) => e.version === row.version)?.inputs,
      row.taskId,
    )
    // Link the independent staged copy, never the immutable blob. Neither path replaces an existing file.
    check(
      destination(db, row.rootId, row.path, source).directory === directory,
      'changed_root',
      '目录已变更',
    )
    try {
      try {
        await link(tmp, file)
      } catch (e) {
        if (
          !['EXDEV', 'EOPNOTSUPP', 'ENOTSUP', 'EPERM', 'ENOSYS'].includes(
            (e as NodeJS.ErrnoException).code ?? '',
          )
        )
          throw e
        delete row.createdFile
        await copyFile(tmp, file, constants.COPYFILE_EXCL)
      }
      return 'saved'
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        delete row.createdFile
        return 'same'
      }
      throw e
    }
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

/** Never redeliver on a lost HTTP response or power failure. The owner may check a path again. */
export function publisher(work: Work) {
  const db = work.db
  function settleRecord(row: Publication) {
    db.put('publications', row, row.artifactId, row.state)
    if (row.original) {
      db.remove('installMoves', row.id)
      work.originalSettled(row)
    }
  }
  const live = new Map<string, Promise<void>>()
  function finishGroup(id: string, recover: boolean) {
    const rows = db.list(
      'publications',
      "AND state='writing' AND json_extract(body,'$.group.id')=? ORDER BY seq",
      id,
    )
    if (!rows.length) return
    const outcomes = settleOriginalGroup(db, rows, recover)
    db.write(
      () => outcomes.forEach(settleRecord),
      () => rows[0]!.taskId,
    )
  }
  for (const pending of db.list(
    'publications',
    "AND state='saved' AND json_extract(body,'$.recall.state')='pending'",
  ))
    settleRecall(db, pending, true)
  const interrupted = db.list('publications', "AND state='writing'")
  for (const id of new Set(interrupted.flatMap((row) => (row.group ? [row.group.id] : []))))
    finishGroup(id, true)
  const singles = interrupted.filter((row) => !row.group)
  if (singles.length)
    db.write(() => {
      for (const row of singles)
        settleRecord(
          reconcileOriginal(db, row) ?? {
            ...row,
            state: 'unknown',
            message: '上次保存中断，请核对文件。',
          },
        )
    })
  async function finish(row: Publication) {
    if (row.group) return finishGroup(row.group.id, false)
    let outcome: Publication['state'] = 'failed',
      message: string | undefined,
      code: string | undefined
    try {
      const result = row.original ? installOriginal(db, row) : await install(db, row)
      const { current } = await inspectPublication(db, row.id)
      if (current === 'matching') outcome = result
      else if (result === 'same') message = '已有同名文件且内容不一致或无法核对，请另存为其他名称。'
      else {
        outcome = 'unknown'
        message = '文件写入后已发生变化，请先核对。'
      }
    } catch (e) {
      if (e instanceof WorkError) code = e.code
      if (code === 'unverified_save') outcome = 'unknown'
      message = e instanceof WorkError ? e.message : '保存失败，请检查目录、写入权限和剩余空间。'
    }
    db.write(
      () => settleRecord({ ...row, state: outcome, message, code }),
      () => row.taskId,
    )
  }
  return {
    settle(id: string) {
      const pending = live.get(id)
      if (pending) return pending
      const row = db.require('publications', id)
      if (row.recall?.state === 'pending') return settleRecall(db, row, false)
      if (row.state !== 'writing') return
      const done = finish(row).finally(() => live.delete(id))
      live.set(id, done)
      return done
    },
    async close() {
      await Promise.allSettled(live.values())
    },
  }
}
