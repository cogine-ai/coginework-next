import { originalLimit } from '../../protocol/text-file.ts'
import { checkOutputContent } from './output-content.ts'
import { isUtf8 } from 'node:buffer'
import { dirname, join } from 'node:path'
import {
  closeSync,
  openSync,
  writeFileSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  renameSync,
  unlinkSync,
} from 'node:fs'
import { createTwoFilesPatch } from 'diff'
import type { OriginalPreview, Publication, Task, Turn } from '../../protocol/views.ts'
import type { ActionOf } from '../../protocol/commands.ts'
import { key, digest, stable, type Store } from '../store.ts'
import { check, WorkError } from '../errors.ts'
import { readResource, scoped, sourceBytes, stash } from './resources.ts'
import { supportedOriginal, originalKey } from './original-target.ts'
import { changesTo, requireCurrent } from './inputs.ts'
import { indexEntry } from './git.ts'
import { mergeText } from './coediting.ts'

function text(data: Buffer) {
  check(
    data.length <= originalLimit && isUtf8(data) && !data.includes(0),
    'bad_text',
    '直接修改仅支持 512 KB 内的 UTF-8 文本。请另存副本。',
  )
  return data.toString()
}

// Preserve BOM, newline style and final termination from the original.
function formatLike(base: string, draft: string) {
  const bom = base.startsWith('\uFEFF') ? '\uFEFF' : ''
  const newline = base.includes('\r\n') ? '\r\n' : '\n'
  const final = base.endsWith('\n') ? newline : ''
  check(
    !/\r(?!\n)/.test(base) && !(newline === '\r\n' && /(?:^|[^\r])\n/.test(base)),
    'mixed_newlines',
    '原件包含混合换行，请核对格式后另存。',
  )
  return (
    bom +
    draft
      .replace(/^\uFEFF/, '')
      .replace(/\r?\n$/, '')
      .replace(/\r?\n/g, newline) +
    final
  )
}

function targetFor(db: Store, task: Task, turn: Turn, id: string, mode: 'disk' | 'copy' = 'disk') {
  check(
    task.id === turn.taskId &&
      !task.active &&
      !task.archived &&
      !task.legacy &&
      turn.status === 'done' &&
      !turn.legacy,
    'not_available',
    '请在工作结束后核对本轮原件。',
  )
  const target = turn.originals?.find((t) => t.source?.id === id)
  const source = target?.source
  check(
    target &&
      target.artifactId &&
      source?.rootId &&
      source.path &&
      (mode === 'copy' || task.roots.includes(source.rootId) || turn.files.includes(id)) &&
      supportedOriginal(source.name),
    'wrong_original',
    '请先关联原件所在的工作目录。',
  )
  check(
    mode === 'copy' || !target.unavailable,
    'cannot_install',
    target.unavailable ?? '原件暂时不能写回。',
  )
  const current = db.get('editTargets', originalKey(task.id, source.rootId, source.path))
  check(!current || current.turnId === turn.id, 'superseded', '此原件已有更新的改稿，请打开最新轮次。')
  check(
    target.stage !== 'cancelled' &&
      target.stage !== 'accepted' &&
      target.stage !== 'matched' &&
      target.publication?.state !== 'writing',
    'stale_preview',
    '此项已处理或正在保存。请刷新后重新预览。',
  )
  const artifact = db.require('artifacts', target.artifactId)
  check(
    artifact.taskId === task.id && artifact.name === source.name,
    'wrong_artifact',
    '原件和改稿不匹配。',
  )
  return { target, artifact, source, rootId: source.rootId, path: source.path }
}

function prepare(db: Store, task: Task, turn: Turn, id: string) {
  const { target, artifact, source, rootId, path } = targetFor(db, task, turn, id)
  const undo = target.stage === 'applied'
  const sources = undo ? undefined : artifact.editions.at(-1)?.inputs
  requireCurrent(db, sources, task.id)
  const applied = undo && target.installed ? db.require('publications', target.installed) : undefined
  const prior = applied?.original
  check(
    !undo ||
      (applied &&
        prior?.operation === 'apply' &&
        prior.sourceId === id &&
        prior.turnId === turn.id &&
        applied.taskId === task.id &&
        applied.artifactId === artifact.id),
    'bad_undo',
    '当前版本没有可以撤销的写回记录。',
  )
  const base = applied ? db.require('resources', applied.resourceId) : source
  const proposal = prior ? db.require('resources', prior.beforeId) : artifact.editions.at(-1)!.resource
  const original = text(readResource(db, base))
  const draft = text(readResource(db, proposal))
  const current = text(sourceBytes(db, rootId, path, originalLimit))
  const requested = undo ? draft : formatLike(original, draft)
  check(
    undo || requested !== original || current === original,
    'no_changes',
    '原件已变化，请核对是否需要修改。',
  )
  const result = mergeText(original, current, requested)
  check(
    result !== undefined,
    'conflict',
    '原件同一位置也被修改，已保留现场内容。请重新读取原件并调整改稿。',
  )
  if (!undo) checkOutputContent(source.name, Buffer.from(result))
  const before = digest(current),
    after = digest(result)
  const index = indexEntry(scoped(db.require('roots', rootId), path))
  const operation = undo ? 'undo' : 'apply'
  const version = applied?.version ?? artifact.version
  const token = digest(
    stable([
      turn.id,
      id,
      artifact.id,
      version,
      target.publication?.id,
      operation,
      before,
      after,
      index,
      ...(sources?.length ? [sources] : []),
    ]),
  )
  const patch = createTwoFilesPatch(
    path,
    path,
    current,
    result,
    '当前文件',
    undo ? '撤销后' : '应用后',
    { context: 3, timeout: 80, maxEditLength: 4000 },
  )
  check(
    patch !== undefined && patch.length < 200_000 && Buffer.byteLength(result) <= originalLimit,
    'large_patch',
    '改动过多，无法展示完整差异。请分次修改。',
  )
  const preview: OriginalPreview = {
    indexEntry: index,
    sources,
    path,
    before,
    after,
    token,
    operation,
    patch: before === after ? '' : patch.slice(patch.search(/^@@ /m)),
    merged: current !== original,
    version,
  }
  return { target, artifact, rootId, path, current, result, preview }
}

export function previewOriginal(db: Store, task: Task, turn: Turn, id: string) {
  return prepare(db, task, turn, id).preview
}

export function refreshOriginal(db: Store, task: Task, turn: Turn, a: ActionOf<'original.refresh'>) {
  const { artifact, target, rootId, path } = targetFor(db, task, turn, a.sourceId)
  check(
    artifact.version === a.version && target.stage === 'draft' && task.roots.includes(rootId),
    'stale_preview',
    '请先核对最新改稿。',
  )
  const inputs = artifact.editions.at(-1)?.inputs
  const changed = changesTo(db, inputs, task.id)
  const copy = (id: string, p: string) => {
    const ref = stash(db, p.split('/').at(-1)!, sourceBytes(db, id, p), { rootId: id, path: p })
    if (!db.get('resources', ref.id)) db.put('resources', ref, id)
    return ref
  }
  const current = copy(rootId, path)
  check(changed.length || current.id !== a.sourceId, 'unchanged', '原件和依据未变化，请重新查看差异。')
  const files = [current.id]
  for (const use of inputs ?? []) {
    const ref = db.require('resources', use.resourceId)
    if (use.policy === 'current' && ref.rootId && ref.path) {
      check(task.roots.includes(ref.rootId), 'missing_directory', '请先连接依据所在的工作目录。')
      files.push(copy(ref.rootId, ref.path).id)
    } else files.push(ref.id)
  }
  check(files.length <= 24, 'too_many', '资料过多，请分组核对。')
  return {
    files,
    originalId: current.id,
    text:
      '只重新核对并修改「' +
      path +
      '」这一份原件。请按最新资料复算，其他工作保留，不重复任何外部操作。原要求如下，若涉及多份文件，只处理本次指定的一份。\n' +
      [turn.text, ...(turn.previousCorrections ?? []).map((c) => c.text), turn.correction?.text]
        .filter(Boolean)
        .join('\n')
        .slice(0, 63000),
  }
}

export function acceptCopy(db: Store, task: Task, turn: Turn, a: ActionOf<'original.accept'>) {
  const { target, artifact } = targetFor(db, task, turn, a.sourceId, 'copy')
  check(
    artifact.version === a.version && target.stage !== 'applied',
    'stale_preview',
    '请重新查看最新改稿。',
  )
  readResource(db, artifact.editions.at(-1)!.resource)
  target.stage = 'accepted'
}

export function requestOriginal(db: Store, task: Task, turn: Turn, a: ActionOf<'original.commit'>) {
  const { target, artifact, rootId, path, current, result, preview } = prepare(
    db,
    task,
    turn,
    a.sourceId,
  )
  check(
    preview.token === a.preview,
    'stale_preview',
    '原件或改稿已经变化，或暂存区更新，请重新预览差异。',
  )
  const save = (value: string) => {
    const resource = stash(db, artifact.name, Buffer.from(value))
    db.put('resources', resource)
    return resource.id
  }
  const id = key(),
    created = Date.now()
  const row: Publication = {
    id,
    taskId: task.id,
    artifactId: artifact.id,
    rootId,
    path,
    version: preview.version,
    created,
    state: 'writing',
    resourceId: save(result),
    original: {
      beforeId: save(current),
      indexEntry: preview.indexEntry,
      undoOf: preview.operation === 'undo' ? target.installed : undefined,
      operation: preview.operation,
      turnId: turn.id,
      sourceId: a.sourceId,
    },
  }
  db.put('publications', row, artifact.id, 'writing')
  target.publication = { id, created, version: preview.version, state: 'writing' }
  db.turn(turn)
  return { taskId: task.id, turnId: turn.id, publicationId: id }
}

// All previews must still denote the same operation on distinct originals.
// The command transaction rolls back all receipts if any member is stale.
export function requestOriginalGroup(
  db: Store,
  task: Task,
  turn: Turn,
  a: ActionOf<'original.commitGroup'>,
) {
  const seen = new Set<string>()
  const rows = a.members.map((member) => {
    const target = turn.originals?.find((t) => t.source?.id === member.sourceId)
    check(
      target &&
        (target.stage === 'applied' ? 'undo' : 'apply') === a.operation &&
        !seen.has(member.sourceId),
      'stale_preview',
      '原件列表或操作已变化，请重新预览整组差异。',
    )
    seen.add(member.sourceId)
    const receipt = requestOriginal(db, task, turn, {
      kind: 'original.commit',
      taskId: task.id,
      turnId: turn.id,
      ...member,
    })
    return db.require('publications', receipt.publicationId)
  })
  const id = rows[0]!.id
  rows.forEach((row, index) =>
    db.put(
      'publications',
      { ...row, group: { id, index, count: rows.length } },
      row.artifactId,
      'writing',
    ),
  )
  return { taskId: task.id, turnId: turn.id, publicationId: id, publicationIds: rows.map((r) => r.id) }
}

// Command acceptance and external replacement are separate. Never re-issue an
// interrupted move on startup. Check the target again after staging beside it.
export function installOriginal(db: Store, row: Publication, validateOnly = false, rollback = false) {
  const { rootId, path } = row
  const root = db.require('roots', rootId)
  const before = db.require('resources', row.original!.beforeId)
  const after = db.require('resources', row.resourceId)
  const data = readResource(db, after)
  const file = scoped(root, path)
  const old = lstatSync(file)
  const move = rollback ? db.get('installMoves', row.id) : undefined
  const inputs =
    row.original?.operation === 'apply'
      ? db.require('artifacts', row.artifactId).editions.find((e) => e.version === row.version)?.inputs
      : undefined
  const equal = () => {
    requireCurrent(db, inputs, row.taskId)
    const latest = lstatSync(scoped(root, path))
    check(
      (!rollback ||
        (move &&
          move.dev === latest.dev &&
          move.ino === latest.ino &&
          move.birth === latest.birthtimeMs)) &&
        latest.isFile() &&
        latest.nlink === 1 &&
        old.dev === latest.dev &&
        old.ino === latest.ino &&
        old.mode === latest.mode &&
        (db.require('tasks', row.taskId).roots.includes(rootId) ||
          db.require('turns', row.original!.turnId).files.includes(row.original!.sourceId)) &&
        digest(sourceBytes(db, rootId, path, originalLimit)) === before.hash,
      'stale_preview',
      '文件或目录已改变，请重新预览。',
    )
  }
  function checkStage() {
    check(
      indexEntry(file) === row.original!.indexEntry,
      'stale_preview',
      'Git 暂存区已变化，已保留当前文件，请重新预览。',
    )
  }
  checkStage()
  equal()
  if (validateOnly || before.hash === after.hash) return 'same' as const
  const staged = join(dirname(file), '.cw-' + key() + '.tmp')
  const fd = openSync(staged, 'wx', 0o600)
  let moved = false
  try {
    try {
      writeFileSync(fd, data)
      fchmodSync(fd, old.mode & 0o777)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // Record the staged file identity before moving it. If the host dies between
    // rename and receipt, identical bytes alone do not confer an undo right.
    const identity = lstatSync(staged)
    // During compensation keep the original move receipt until the
    // whole group settles. Recovery can still identify our exact file.
    if (!rollback)
      db.write(() =>
        db.put(
          'installMoves',
          { id: row.id, dev: identity.dev, ino: identity.ino, birth: identity.birthtimeMs },
          row.taskId,
        ),
      )
    checkStage()
    equal()
    renameSync(staged, file)
    moved = true
    try {
      if (digest(sourceBytes(db, rootId, path, originalLimit)) === after.hash) return 'saved' as const
    } catch {}
    throw new WorkError('unverified_save', '写入后未能确认原路径的内容，请先核对文件。')
  } finally {
    if (!moved)
      try {
        unlinkSync(staged)
      } catch {}
  }
}

export function reconcileOriginal(
  db: Store,
  row: Publication,
  recovering = true,
): Publication | undefined {
  if (!row.original) return
  try {
    const root = db.require('roots', row.rootId)
    const after = db.require('resources', row.resourceId)
    const staged = db.get('installMoves', row.id)
    const file = scoped(root, row.path)
    const identity = lstatSync(file)
    if (
      !identity.isFile() ||
      identity.nlink !== 1 ||
      digest(sourceBytes(db, row.rootId, row.path, originalLimit)) !== after.hash
    )
      return
    const current = lstatSync(scoped(root, row.path))
    if (
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      current.mtimeMs !== identity.mtimeMs
    )
      return
    const saved =
      staged &&
      staged.dev === current.dev &&
      staged.ino === current.ino &&
      staged.ino !== 0 &&
      staged.birth === current.birthtimeMs
    return {
      ...row,
      state: saved ? 'saved' : 'same',
      message: recovering
        ? saved
          ? '重启后已读回并核对上次写入。'
          : '重启后核对原件内容已一致，未重复写入。'
        : saved
          ? '已读回并核对原件。'
          : '内容一致，未重复写入。',
    }
  } catch {
    return
  }
}

// A group has a durable intent per original. File systems do not offer a
// cross-file rename. On failure compensate only moves we can still identify
// by both inode and content, never a colleague's coincidentally equal file.
export function settleOriginalGroup(
  db: Store,
  rows: Publication[],
  recovering: boolean,
): Publication[] {
  const group = rows[0]!.group!
  const complete =
    rows.length === group.count &&
    rows.every(
      (r, i) =>
        r.group?.index === i && r.original && r.group.id === group.id && r.taskId === rows[0]!.taskId,
    )
  const failure = (
    row: Publication,
    state: 'unknown' | 'failed',
    code: string,
    message: string,
  ): Publication => ({ ...row, state, code, message })
  if (!complete)
    return rows.map((row) =>
      failure(row, 'unknown', 'incomplete_group', '整组记录不完整，请核对每份原件。'),
    )
  let reason = '上次整组操作中断。'
  if (!recovering) {
    try {
      for (const row of rows) installOriginal(db, row, true)
      for (const row of rows) installOriginal(db, row)
      reason = '原件在读回时发生变化。'
    } catch (error) {
      reason = error instanceof WorkError ? error.message : '整组操作未完成，请检查目录或写入权限。'
    }
  }
  const observed = rows.map((row) => reconcileOriginal(db, row, recovering))
  if (observed.every((row) => !!row)) return observed as Publication[]
  const outcomes: Publication[] = []
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    const prior = row.original!
    try {
      if (observed[i]?.state === 'saved' && reconcileOriginal(db, row)?.state === 'saved') {
        // Use the content just verified as the CAS precondition. The inverse
        // has its own before image and is never a second model action.
        const reverse: Publication = {
          ...row,
          resourceId: prior.beforeId,
          original: { ...prior, beforeId: row.resourceId, operation: 'undo' },
        }
        installOriginal(db, reverse, false, true)
        outcomes.unshift(
          failure(row, 'failed', 'group_restored', reason + ' 此项已恢复到整组操作前的内容。'),
        )
      } else {
        const unchanged =
          digest(sourceBytes(db, row.rootId, row.path, originalLimit)) ===
          db.require('resources', prior.beforeId).hash
        const untouched = !db.get('installMoves', row.id)
        outcomes.unshift(
          unchanged || untouched
            ? failure(row, 'failed', 'group_stopped', reason + ' 未保留本次改动，请重新预览。')
            : failure(row, 'unknown', 'group_changed', reason + ' 内容已另有更改，未自动覆盖。'),
        )
      }
    } catch {
      outcomes.unshift(
        failure(row, 'unknown', 'group_unverified', reason + ' 现场内容未能确认，请单独核对。'),
      )
    }
  }
  return outcomes
}
