import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  constants,
  mkdirSync,
  mkdtempSync,
  lstatSync,
  renameSync,
  rmSync,
  closeSync,
  openSync,
  readSync,
  writeFileSync,
} from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { z } from 'zod'
import { key, lockWorkspace } from '../store.ts'
import { check } from '../errors.ts'
import { skillDocuments } from '../extensions/skill-documents.ts'
import { documentLimit, documentPath } from '../../protocol/skill-files.ts'
import { Snapshot, disjoint } from './source.ts'

const work = 'work.sqlite',
  pi = 'runtime.sqlite',
  manifest = 'manifest.json'
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const file = z.object({ sha256: hash, bytes: z.int().nonnegative() })
const schema = z.strictObject({
  format: z.literal('coginework-backup/v1'),
  created: z.int().positive(),
  space: z.uuid(),
  generation: z.int().positive(),
  work: file,
  runtime: file.optional(),
  skills: z.array(
    file.extend({
      id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
      documents: z
        .array(file.extend({ path: z.string().refine(documentPath) }))
        .max(documentLimit)
        .optional(),
    }),
  ),
})
function stat(path: string) {
  const meta = lstatSync(path)
  check(meta.isFile(), 'invalid_copy', '备份中只能包含普通文件')
  const fd = openSync(path, 'r')
  try {
    const digest = createHash('sha256')
    const buffer = Buffer.allocUnsafe(128 * 1024)
    for (;;) {
      const n = readSync(fd, buffer)
      if (!n) break
      digest.update(buffer.subarray(0, n))
    }
    return { sha256: digest.digest('hex'), bytes: meta.size }
  } finally {
    closeSync(fd)
  }
}
function read(folder: Snapshot, ...parts: string[]) {
  const path = folder.path(...parts)
  check(path && lstatSync(path).isFile(), 'incomplete', '备份或空间缺少文件 ' + parts.at(-1))
  return path
}
function copy(from: Snapshot, parts: string[], to?: string) {
  const src = read(from, ...parts)
  if (!to) return stat(src)
  const dest = join(to, ...parts)
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
  copyFileSync(src, dest, constants.COPYFILE_EXCL)
  return stat(dest)
}
function validate(actual: z.infer<typeof file>, expected: z.infer<typeof file>, name: string) {
  check(
    actual.sha256 === expected.sha256 && actual.bytes === expected.bytes,
    'checksum',
    '文件校验失败 ' + name,
  )
}
function sqlite<T>(path: string, fn: (sql: DatabaseSync) => T, write = false) {
  const db = new DatabaseSync(path, { readOnly: !write, enableDoubleQuotedStringLiterals: false })
  try {
    check(
      db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok',
      'damaged',
      '数据库完整性检查失败',
    )
    return fn(db)
  } finally {
    db.close()
  }
}
function inspect(db: DatabaseSync) {
  check(
    db.prepare('PRAGMA user_version').get()?.user_version === 1,
    'version',
    '请使用匹配的工作空间版本',
  )
  const { space, generation } = z
    .object({ space: z.uuid(), generation: z.int().positive() })
    .parse(db.prepare('SELECT space,generation FROM workspace WHERE singleton=1').get())
  const counts = Object.fromEntries(
    db
      .prepare('SELECT bucket,count(*) AS n FROM items GROUP BY bucket')
      .all()
      .map((r) => [String(r.bucket), Number(r.n)]),
  )
  const count = (where: string) =>
    Number(db.prepare('SELECT count(*) AS n FROM items WHERE ' + where).get()!.n)
  check(
    !count(
      `bucket='links' AND NOT EXISTS (SELECT 1 FROM items AS r WHERE r.bucket='resources' AND r.id=json_extract(items.body,'$.resourceId'))`,
    ),
    'missing_resource',
    '找不到文件关联的原件',
  )
  check(
    !count(
      `bucket IN ('turns','artifacts','links') AND NOT EXISTS (SELECT 1 FROM items AS t WHERE t.bucket='tasks' AND t.id=items.parent)`,
    ),
    'missing_task',
    '找不到所属的任务',
  )
  return {
    space,
    generation,
    counts,
    active: count("bucket='turns' AND state IN ('running','waiting','stopping')"),
    pendingActions: count("bucket='effects' AND state IN ('issued','unknown','queued')"),
    pendingReplies: count(
      "bucket IN ('incoming','outgoing') AND state IN ('sending','pending','unknown')",
    ),
    schedules: count("bucket='schedules' AND json_extract(body,'$.enabled')=1"),
  }
}
function materials(db: DatabaseSync, from: Snapshot, to?: string) {
  let totalBytes = 0,
    files = 0
  for (const row of db
    .prepare(
      "SELECT DISTINCT json_extract(body,'$.hash') AS digest,json_extract(body,'$.size') AS size FROM items WHERE bucket='resources'",
    )
    .iterate()) {
    const id = hash.parse(row.digest)
    const value = copy(from, ['blobs', id.slice(0, 2), id], to)
    validate(value, { sha256: id, bytes: Number(row.size) }, id)
    totalBytes += value.bytes
    files++
  }
  return { files, totalBytes }
}
// Do not create an empty store when the user selects the wrong data directory.
function exclusive<T>(root: string, fn: (source: Snapshot, db: DatabaseSync) => T) {
  const source = new Snapshot(root)
  const path = read(source, work)
  const lock = lockWorkspace(root)
  try {
    return sqlite(path, (db) => fn(source, db))
  } finally {
    lock.close()
  }
}
function stage<T>(destination: string, action: (dir: string) => T) {
  const target = resolve(destination)
  const empty = () =>
    check(
      !lstatSync(target, { throwIfNoEntry: false }),
      'occupied',
      '目标已存在，请为副本选择一个全新的目录',
    )
  empty()
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  const temp = mkdtempSync(join(dirname(target), '.cw-prepare-'))
  try {
    const value = action(temp)
    empty()
    renameSync(temp, target)
    return value
  } catch (error) {
    rmSync(temp, { recursive: true, force: true })
    throw error
  }
}
function checkRuntime(source: Snapshot, needed: boolean) {
  const path = source.path(pi)
  check(path || !needed, 'missing_runtime', '缺少 Pi 运行记录，不能恢复原有对话')
  return path
}
export function doctor(root: string) {
  return exclusive(root, (source, db) => {
    const details = inspect(db)
    const runtime = checkRuntime(source, hasPi(db))
    if (runtime) sqlite(runtime, () => {})
    return { ...details, ...materials(db, source), runtime: !!runtime }
  })
}
function hasPi(db: DatabaseSync) {
  return !!db
    .prepare(
      "SELECT id FROM items WHERE bucket='turns' AND state!='removed' AND json_extract(body,'$.legacy') IS NULL AND json_extract(body,'$.model')!='workbench' LIMIT 1",
    )
    .get()
}
function quiescent(status: ReturnType<typeof inspect>) {
  check(status.active === 0, 'active', '请先完成或停止运行中的工作和等待中的提问，再关闭主机备份')
}
const manual = 'manual'
const reconnect = [
  '重新选择工作目录',
  '重新连接模型、插件和渠道',
  '手动启用已核对的计划与技能',
  '在主机上重新配对其他设备',
]
export function backup(root: string, directory: string) {
  disjoint(root, directory)
  return exclusive(root, (source, db) => {
    const state = inspect(db)
    quiescent(state)
    const runtime = checkRuntime(source, hasPi(db))
    return stage(directory, (temp) => {
      // VACUUM INTO includes committed WAL data. Never copy a live database file or a host lock.
      const out = join(temp, work)
      db.prepare('VACUUM INTO ?').run(out)
      sqlite(
        out,
        (copy) => {
          copy.exec(`PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;
          DROP TABLE IF EXISTS devices; DROP TABLE IF EXISTS invite; DROP TABLE IF EXISTS connect_state;
          DELETE FROM receipts; DELETE FROM items WHERE bucket IN ('editorSessions','deviceApprovals','installMoves','readSpecs'); VACUUM;`)
        },
        true,
      )
      if (runtime) sqlite(runtime, (sql) => sql.prepare('VACUUM INTO ?').run(join(temp, pi)))
      const blobs = materials(db, source, temp)
      const skills = []
      for (const id of source.dir('skills')?.children() ?? []) {
        if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) continue
        const skill = source.path('skills', id, 'SKILL.md')
        if (!skill) continue
        const path = join(temp, manual, 'skills', id, 'SKILL.md')
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        check(lstatSync(skill).isFile(), 'invalid_skill', '请核对本地技能 ' + id)
        copyFileSync(skill, path, constants.COPYFILE_EXCL)
        const documents = skillDocuments(dirname(skill))
        for (const doc of documents) {
          const parts = doc.path.split('/')
          const from = read(source, 'skills', id, ...parts)
          const target = join(dirname(path), ...parts)
          mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
          copyFileSync(from, target, constants.COPYFILE_EXCL)
          validate(stat(target), doc, doc.path)
        }
        skills.push({ id, ...stat(path), documents: documents.length ? documents : undefined })
      }
      const info = schema.parse({
        format: 'coginework-backup/v1',
        created: Date.now(),
        space: state.space,
        generation: state.generation,
        work: stat(out),
        runtime: runtime ? stat(join(temp, pi)) : undefined,
        skills,
      })
      writeFileSync(join(temp, manifest), JSON.stringify(info, null, 2), {
        mode: 0o600,
        flag: 'wx',
        flush: true,
      })
      return {
        ...state,
        ...blobs,
        created: info.created,
        runtime: !!runtime,
        manualSkills: skills.length,
        reconnect,
      }
    })
  })
}

// A restored copy has a new host identity. Work keeps its IDs, all authority
// over directories, devices and scheduled or in-flight deliveries is detached.
function detach(db: DatabaseSync, generation: number) {
  db.exec(`PRAGMA secure_delete=ON; BEGIN IMMEDIATE;
    DELETE FROM receipts;
    DROP TABLE IF EXISTS devices; DROP TABLE IF EXISTS invite; DROP TABLE IF EXISTS connect_state;
    DELETE FROM items WHERE bucket IN ('roots','chatLinks','publications','replyWatches','editorSessions','deviceApprovals','installMoves','readSpecs');
    UPDATE items SET body=json_set(body,'$.originals',json((
      SELECT json_group_array(json_remove(value,'$.installed','$.publication') ORDER BY key)
        FROM json_each(items.body,'$.originals'))))
      WHERE bucket='turns' AND json_array_length(body,'$.originals')>0;
    UPDATE items SET body=json_set(json_remove(body,'$.retryOnResume'),'$.state','paused',
      '$.message','已换主机。请核对连接器后再继续。','$.revision',json_extract(body,'$.revision')+1),state='paused'
      WHERE bucket='followUps' AND state IN ('waiting','scheduled','checking','paused','ready');
    UPDATE items SET body=json_set(body,'$.enabled',json('false'),'$.revision',json_extract(body,'$.revision')+1),state='off' WHERE bucket='channelRoutes';
    UPDATE items SET body=json_set(body,'$.state','detached'),state='detached' WHERE bucket='outgoing' AND state IN ('pending','declined');
    UPDATE items SET body=json_set(body,'$.state','unknown'),state='unknown' WHERE bucket='outgoing' AND state='sending';
    UPDATE items SET body=json_set(body,'$.origin','restored') WHERE bucket='tasks' AND
      (json_extract(body,'$.origin') GLOB 'acp:*' OR json_extract(body,'$.origin') GLOB 'mcp:*');
    UPDATE items SET body=json_set(body,'$.roots',json('[]')) WHERE bucket='tasks' AND json_array_length(body,'$.roots')>0;
    UPDATE items SET body=json_set(body,'$.last.state','failed') WHERE bucket='schedules' AND json_extract(body,'$.last.state')='retry';
    UPDATE items SET body=json_remove(json_set(body,'$.enabled',json('false'),'$.next',NULL),'$.retryAt','$.sourceWait'),state='off' WHERE bucket='schedules';
    UPDATE items SET body=json_set(body,'$.delivery','unknown'),state='unknown' WHERE bucket='incoming' AND state IN ('pending','sending');
    UPDATE items SET body=json_set(body,'$.state','unknown'),state='unknown' WHERE bucket='effects' AND state='issued';`)
  db.prepare('UPDATE workspace SET host=?,generation=?,cursor=cursor+1 WHERE singleton=1').run(
    key(),
    generation,
  )
  db.exec('COMMIT')
}
export function restore(directory: string, root: string) {
  disjoint(directory, root)
  const source = new Snapshot(directory)
  const info = schema.parse(source.json(manifest))
  return stage(root, (temp) => {
    validate(copy(source, [work], temp), info.work, work)
    if (info.runtime) {
      validate(copy(source, [pi], temp), info.runtime, pi)
      sqlite(join(temp, pi), () => {})
    }
    for (const entry of info.skills) {
      const parts = [manual, 'skills', entry.id, 'SKILL.md']
      validate(copy(source, parts, temp), entry, entry.id)
      for (const doc of entry.documents ?? []) {
        validate(
          copy(source, [manual, 'skills', entry.id, ...doc.path.split('/')], temp),
          doc,
          doc.path,
        )
      }
    }
    return sqlite(
      join(temp, work),
      (db) => {
        const previous = inspect(db)
        quiescent(previous)
        check(
          previous.space === info.space && previous.generation === info.generation,
          'mismatch',
          '数据库与备份清单不一致',
        )
        check(!hasPi(db) || info.runtime, 'missing_runtime', '备份缺少 Pi 运行记录')
        const blobs = materials(db, source, temp)
        detach(db, Math.max(previous.generation + 1, Date.now()))
        return {
          ...inspect(db),
          ...blobs,
          pausedSchedules: previous.schedules,
          runtime: !!info.runtime,
          manualSkills: info.skills.length,
          reconnect,
        }
      },
      true,
    )
  })
}
