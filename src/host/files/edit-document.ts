import type { ActionOf, Command } from '../../protocol/commands.ts'
import type { Artifact, Resource } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import { type Actor, type Store, key } from '../store.ts'
import { append, canRead } from './artifacts.ts'
import { renderOffice, checkOffice, filledName, fillForm } from './documents.ts'
import { readResource, stash } from './resources.ts'

type Edit = ActionOf<'office.export' | 'office.save' | 'pdf.fill'>

function origin(
  db: Store,
  a: Edit,
): { ref: Resource; previous?: Artifact; source: NonNullable<Artifact['derivedFrom']> } {
  const task = db.require('tasks', a.taskId)
  check(!task.archived && !task.legacy, 'archived', '请先恢复任务或从旧记录分叉')
  const base = a.kind === 'office.export' ? a : a.base
  if (base) {
    const art = db.require('artifacts', base.artifactId)
    const ref = art.editions.find((e) => e.version === base.version)?.resource
    check(art.taskId === task.id && ref, 'not_found', '找不到这个版本')
    if (a.kind === 'office.export') {
      check(
        ['markdown', 'text'].includes(art.kind) && /\.(md|txt)$/i.test(art.name),
        'format',
        '请选择笔记或纯文本文件',
      )
    } else {
      const kind = a.kind === 'pdf.fill' ? 'file' : 'office'
      check(art.kind === kind && ref.id === a.source, 'bad_source', '请选择要编辑的文件')
      check(
        art.version === base.version,
        'changed_artifact',
        '其他设备已更新这份文件。可以把你的修改另存为副本。',
      )
    }
    return {
      ref,
      previous: a.kind === 'office.export' ? undefined : art,
      source: { resource: ref, artifactId: art.id, version: base.version },
    }
  }
  check(a.kind !== 'office.export' && canRead(db, a.taskId, a.source), 'not_found', '找不到原始文件')
  const ref = db.require('resources', a.source)
  return {
    ref,
    source: {
      resource: { id: ref.id, name: ref.name, hash: ref.hash, mime: ref.mime, size: ref.size },
    },
  }
}

export async function editDocument(db: Store, actor: Actor, command: Command, recheck: () => void) {
  const prior = db.reconcile(actor, command)
  if (prior.state === 'accepted') return prior.receipt
  check(prior.state !== 'withdrawn', 'withdrawn', '已取消文档操作')
  const a = command.action
  check(
    a.kind === 'office.export' || a.kind === 'office.save' || a.kind === 'pdf.fill',
    'bad_command',
    '请选择文档操作',
  )
  const { ref } = origin(db, a)
  let data: Resource
  if (a.kind === 'office.export') {
    const bytes = await renderOffice(ref.name, readResource(db, ref), a.format)
    data = stash(db, ref.name.replace(/\.[^.]+$/, '.' + a.format), bytes)
  } else if (a.kind === 'pdf.fill') {
    const result = await fillForm(db, ref, a.edits)
    recheck()
    data = stash(db, a.base ? ref.name : filledName(ref.name), result.file)
  } else {
    data = db.require('resources', a.result)
    check(
      /\.(docx|pptx|xlsx)$/i.test(ref.name) && ref.name === data.name && !data.rootId,
      'format',
      '排版文件须保留原始名称、格式',
    )
    await checkOffice(db, data)
  }
  recheck()
  return db.dispatch(actor, command, () => {
    const { previous, source } = origin(db, a)
    const next = append(
      db,
      previous ?? {
        id: key(),
        taskId: a.taskId,
        name: data.name,
        kind: a.kind === 'pdf.fill' ? 'file' : 'office',
        version: 0,
        editions: [],
        notes: [],
        derivedFrom: source,
      },
      data,
    )
    return { taskId: a.taskId, entityId: next.id, revision: next.version }
  })
}
