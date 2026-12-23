import { draftInputs, preparingFor, pendingDrafts } from './prepared.ts'
import { independentDraft, requirePrerequisite } from './prerequisites.ts'
import { extname } from 'node:path'
import type { ActionOf } from '../../protocol/commands.ts'
import type { Adjustment, Artifact, Resource, Turn, Edition } from '../../protocol/views.ts'
import { Store, digest, key, stable } from '../store.ts'
import type { Work, Job } from '../work.ts'
import { check, WorkError } from '../errors.ts'
import { usedInputs, requireCurrent, type RowUse } from './inputs.ts'
import { bindDraft, draftSource } from './original-target.ts'
import { editionLabel, namedResults } from './coediting.ts'
import { readResource, stash, validName } from './resources.ts'

export function linkFile(db: Store, taskId: string, ref: Resource, result = false) {
  const id = digest(stable([taskId, ref.id]))
  if (!result || !db.get('links', id))
    db.put('links', { id, resourceId: ref.id }, taskId, result ? 'result' : 'input')
}
export function canRead(db: Store, taskId: string, id: string) {
  return !!db.get('links', digest(stable([taskId, id])))
}
export function append(
  db: Store,
  artifact: Artifact,
  res: Resource,
  {
    turn,
    adjustment,
    report,
    bundle,
    analysis,
    programSignature,
    preparedFor,
    inputs,
  }: {
    turn?: Turn
    preparedFor?: string
    adjustment?: Adjustment
    report?: Edition['report']
    bundle?: true
    analysis?: Output['analysis']
    programSignature?: string
    inputs?: Edition['inputs']
  } = {},
) {
  db.put('resources', res)
  linkFile(db, artifact.taskId, res, true)
  const version = artifact.version + 1
  const editions = [
    ...artifact.editions,
    {
      version,
      resource: res,
      created: Date.now(),
      turnId: turn?.id,
      programSignature,
      preparedFor,
      inputs: inputs ?? artifact.editions.at(-1)?.inputs,
      attempt: turn?.attempt,
      revision: turn?.revision,
      adjustment,
      report,
      analysis,
      bundle,
    },
  ]
  return db.put('artifacts', { ...artifact, editions, version }, artifact.taskId)
}

export type Output = {
  amendment?: { receipt: NonNullable<Turn['amendment']>; reply: string; usage?: Turn['usage'] }
  preparedFor?: string
  rows?: RowUse[]
  approvedInputs?: Resource[]
  target?: string
  exactPatch?: true
  programSignature?: string
  report?: Edition['report']
  analysis?: import('../../protocol/analysis.ts').Analysis
  name: string
  kind: Artifact['kind']
  bytes: Uint8Array
  // ZIP envelope timestamps can change across a replay of the identical tool invocation.
  bundle?: true
  media?: string[]
  contentKey?: string
  derivedFrom?: Artifact['derivedFrom']
  artifactId?: string
  version?: number
}
function document(old: Artifact, taskId: string, version?: number) {
  check(old.taskId === taskId, 'wrong_task', '成果不属于本任务')
  check(old.version === version, 'changed_artifact', '成果已更新，请先查看最新版本')
  return old
}
export function deliver(work: Work, job: Job, revision: number, output: Output) {
  const { db } = work
  const name = validName(output.name)
  const contentKey = output.contentKey ?? digest(output.bytes)
  const effect = digest(
    stable([
      job,
      name,
      output.artifactId,
      output.version,
      contentKey,
      ...(revision ? [revision] : []),
      ...(output.target ? [output.target] : []),
      ...(output.preparedFor ? [output.preparedFor] : []),
      ...(output.programSignature ? [output.programSignature] : []),
    ]),
  )
  return db.write(
    () => {
      const t = work.current(job)
      check(
        t && t.status !== 'stopping' && t.revision === revision && t.correction?.state !== 'received',
        'stale_plan',
        '本轮要求已改变，请按最新要求重做',
      )
      const previous = db.get('effects', effect)
      if (previous?.result) return db.require('artifacts', previous.result)
      check(!t.reversal, 'reversal_pending', '请通过已确认的写回记录撤销，不要另写文件。')
      const verbatim = t.expected?.find((f) => f.name === name && f.state !== 'cancelled')?.verbatimHash
      check(
        !verbatim || verbatim === digest(output.bytes),
        'changed_quote',
        '未保存。正文与用户要求逐字保留的原文不同。请复制引号内的完整内容，保留原标点、空格和换行。',
      )
      const waiting = preparingFor(t)
      const draft = waiting && pendingDrafts(waiting).find((d) => d.name === name)
      if (waiting || output.preparedFor)
        check(
          waiting &&
            output.preparedFor === waiting.id &&
            draft &&
            !draft.artifactId &&
            !output.target &&
            !output.artifactId &&
            !output.version &&
            !output.derivedFrom &&
            !output.programSignature &&
            !t.originals?.length &&
            ['text', 'markdown', 'office'].includes(output.kind),
          'stale_preparation',
          '原问题或答复已有变化，请按当前要求处理，不再保存待答时的计划。',
        )
      requirePrerequisite(db, t, draft?.name)
      const existingArtifact = output.artifactId
        ? document(db.require('artifacts', output.artifactId), job.taskId, output.version)
        : undefined
      const source =
        !output.derivedFrom && !output.programSignature && ['markdown', 'text'].includes(output.kind)
          ? draftSource(
              db,
              t,
              name,
              output.target ?? (t.originals?.length ? existingArtifact?.original?.path : undefined),
            )
          : undefined
      if (source && existingArtifact) {
        const previous = existingArtifact.editions.at(-1)?.turnId
        const author = previous && db.get('turns', previous)
        const continuing =
          t.originalId === source.id &&
          author &&
          author.taskId === t.taskId &&
          author.originals?.some(
            (o) =>
              o.artifactId === existingArtifact.id && o.source?.id === source.id && o.stage === 'draft',
          )
        check(
          continuing ||
            t.originals?.some(
              (o) =>
                o.artifactId === existingArtifact.id &&
                o.source?.id === source.id &&
                o.stage === 'draft',
            ),
          'wrong_original',
          '该成果属于旧版。请用 read_material 重读当前目录中的 ' +
            source.path +
            '，再用 edit_document 传 target 路径，不带旧 artifactId。',
        )
      }
      if (source && !existingArtifact && !output.exactPatch) {
        const reads = t.steps.filter((s) => s.status === 'done' && s.reading?.resource.id === source.id)
        check(
          reads.some((s) => s.reading?.point.range?.complete) ||
            (!reads.length && source.size <= 14000 && t.files.includes(source.id)),
          'partial_read',
          '只读到了原件的部分内容。请用 edit_document 的 target 和唯一片段定点修改，避免覆盖未读内容。',
        )
      }
      if (t.refreshOf && !t.revision)
        check(
          source?.id === t.originalId && !existingArtifact,
          'wrong_original',
          '请只为选中的原件生成新改稿，保留之前的所有成果。',
        )
      const original =
        source?.rootId && source.path ? { rootId: source.rootId, path: source.path } : undefined
      if (existingArtifact?.original && original)
        check(
          existingArtifact.original.rootId === original.rootId &&
            existingArtifact.original.path === original.path,
          'wrong_original',
          '请使用这份改稿对应的原件。',
        )
      // Use the final name, including the enforced file type or default
      // extension. A replay was handled above. Don't turn a failed update
      // into a second seemingly identical document.
      if (
        t.model !== 'workbench' &&
        !output.artifactId &&
        !output.derivedFrom &&
        ['office', 'text', 'markdown'].includes(output.kind)
      ) {
        const existing = namedResults(work, job.taskId, name).find(
          (file) =>
            !original ||
            (file.original?.rootId === original.rootId &&
              file.original.path === original.path &&
              file.editions.at(-1)?.turnId === t.id &&
              file.editions.at(-1)?.revision === revision &&
              file.editions.at(-1)?.attempt === t.attempt),
        )
        if (existing)
          throw new WorkError(
            'result_exists',
            '已有同名成果，请读取并修改原件。需另存时请换一个名称。' + editionLabel(existing),
          )
      }
      const old: Artifact = existingArtifact ?? {
        original,
        id: key(),
        taskId: job.taskId,
        name,
        kind: output.kind,
        derivedFrom: output.derivedFrom,
        version: 0,
        editions: [],
        notes: [],
      }
      check(old.kind === output.kind && old.name === name, 'wrong_format', '请保留成果的格式和名称')
      const data = stash(db, name, output.bytes)
      for (const id of output.media ?? []) linkFile(db, job.taskId, db.require('resources', id))
      const active = draftInputs(
        db,
        t,
        draft,
        usedInputs(db, t, output.rows, output.approvedInputs) ?? [],
        old,
      ).filter((u) => u.resourceId !== source?.id)
      const inherited = old.editions
        .at(-1)
        ?.inputs?.filter(
          (prior) =>
            !active?.some(
              (use) =>
                use.name === prior.name &&
                db.get('resources', use.resourceId)?.rootId ===
                  db.get('resources', prior.resourceId)?.rootId,
            ),
        )
      const inputs = [...(inherited ?? []), ...(active ?? [])]
      const evidence = independentDraft(t, draft?.name) ? undefined : t.prerequisite?.proof?.inputs
      for (const proof of evidence ?? []) {
        const i = inputs.findIndex((item) => item.resourceId === proof.resourceId)
        if (i === -1) inputs.push(proof)
        else inputs[i] = proof
      }
      if (source || draft || old.editions.at(-1)?.preparedFor) requireCurrent(db, inputs, job.taskId)
      const result = append(db, old, data, {
        inputs: inputs.length ? inputs : undefined,
        turn: t,
        bundle: output.bundle,
        analysis: output.analysis,
        report: output.report,
        programSignature: output.programSignature,
        preparedFor: output.preparedFor,
      })
      if (draft) {
        draft.artifactId = result.id
        draft.version = result.version
        db.turn(t)
      } else bindDraft(db, t, result, source)
      if (output.amendment) {
        const { receipt, reply, usage } = output.amendment
        check(
          !t.amendment &&
            t.review?.status === 'checking' &&
            receipt.artifactId === result.id &&
            receipt.to === result.version &&
            !result.original &&
            !draft,
          'changed_review',
          '待核对版本已有变化。',
        )
        t.amendment = receipt
        t.reply = reply
        t.usage = usage
        db.turn(t)
      }
      db.put(
        'effects',
        {
          id: effect,
          turnId: t.id,
          state: 'confirmed',
          name: 'deliver',
          args: data.hash,
          result: result.id,
          created: Date.now(),
        },
        t.id,
        'confirmed',
      )
      return result
    },
    () => job.taskId,
  )
}

/** A separate draft keeps the source edition's identity, not its notes or subsequent history. */
export function draftCopy(original: Artifact, version: number): Artifact {
  const resource = original.editions.find((e) => e.version === version)?.resource
  check(resource, 'missing_edition', '没有找到指定版本', 404)
  const suffix =
    original.kind === 'office'
      ? original.name.slice(original.name.lastIndexOf('.'))
      : original.kind === 'design'
        ? '.cw.json'
        : original.kind === 'markdown'
          ? '.md'
          : extname(original.name) || '.txt'
  const stem = original.name.endsWith(suffix) ? original.name.slice(0, -suffix.length) : original.name
  return {
    id: key(),
    taskId: original.taskId,
    name: validName('副本 · ' + Array.from(stem).slice(0, 48).join('') + suffix),
    kind: original.kind,
    version: 0,
    notes: [],
    editions: [],
    derivedFrom: { artifactId: original.id, version, resource },
  }
}

/** Browser edits and annotations use the version visible in the editor, never last-write-wins. */
export function editArtifact(
  db: Store,
  a: ActionOf<'artifact.edit' | 'artifact.note' | 'artifact.resolve'>,
) {
  const original = db.require('artifacts', a.artifactId)
  check(original.taskId === a.taskId, 'wrong_task', '成果不属于本任务')
  if (a.kind === 'artifact.resolve') {
    check(original.version === a.version, 'changed_artifact', '成果已更新，请核对新版后再处理批注。')
    const note = original.notes.find((n) => n.id === a.noteId)
    check(note, 'missing_note', '找不到这条批注。', 404)
    if (a.resolved && !note.resolved) note.resolved = { version: a.version, at: Date.now() }
    if (!a.resolved) delete note.resolved
    db.put('artifacts', original, a.taskId)
    return { taskId: a.taskId, entityId: note.id, revision: a.version }
  }
  if (a.kind === 'artifact.note') {
    // A note belongs to an immutable edition even if another user saves a new one.
    check(
      original.editions.some((e) => e.version === a.version),
      'missing_edition',
      '没有找到指定版本',
      404,
    )
    const note = {
      id: key(),
      version: a.version,
      anchor: a.anchor,
      text: a.text,
      created: Date.now(),
    }
    db.put('artifacts', { ...original, notes: [...original.notes, note] }, a.taskId)
    return { taskId: a.taskId, entityId: note.id, revision: a.version }
  }
  const row = a.asCopy ? draftCopy(original, a.version) : document(original, a.taskId, a.version)
  check(['markdown', 'text'].includes(row.kind), 'binary_file', '请下载原件后编辑', 422)
  const ref = stash(db, row.name, Buffer.from(a.text))
  const result = ref.id === row.editions.at(-1)?.resource.id ? row : append(db, row, ref)
  return { taskId: a.taskId, entityId: row.id, revision: result.version }
}
export function readEdition(db: Store, taskId: string, id: string, version: number) {
  const a = db.require('artifacts', id)
  const resource = a.editions.find((e) => e.version === version)?.resource
  check(resource && a.taskId === taskId, 'missing_artifact', '没有找到指定版本', 404)
  return readResource(db, resource)
}

// Undo is an append, and can only cross a contiguous tail attributable to
// this turn. A coauthor's edition between two writes is an undo boundary.
export function undoArtifact(db: Store, a: ActionOf<'artifact.undo'>, turn: Turn) {
  const file = db.require('artifacts', a.artifactId)
  check(file.taskId === turn.taskId, 'wrong_task', '成果不属于本任务')
  check(file.version === a.version, 'version', '版本已有更新，请重新核对。')
  const tail = file.editions.at(-1)
  check(
    tail?.turnId === turn.id && tail.attempt === turn.attempt,
    'ownership',
    '当前版本不属于本轮助手操作。',
  )
  const before = file.editions.findLast((e) => e.turnId !== turn.id || e.attempt !== turn.attempt)
  check(before, 'new_file', '这是本轮新建的文件，没有可恢复的旧版本。')
  readResource(db, before.resource)
  const updated = append(db, file, before.resource, {
    report: before.report,
    analysis: before.analysis,
    bundle: before.bundle,
  })
  return { taskId: a.taskId, turnId: a.turnId, entityId: file.id, revision: updated.version }
}
