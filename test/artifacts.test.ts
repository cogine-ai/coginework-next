import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { attach } from '../src/host/files/resources.ts'
import { readEdition } from '../src/host/files/artifacts.ts'
import { readWorkbook } from '../src/host/files/tables.ts'
import { canvasSchema, toSvg } from '../src/protocol/design.ts'
import { temp, until } from './helpers.ts'

test('local workbook and editable design save real originals, actionable notes and independent versions', async (t) => {
  const db = new Store(temp(t)),
    work = new Work(db, catalogFor(createModels()))
  const runtime = await openRuntime(work)
  try {
    const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
    const file = attach(db, 'orders.csv', readFileSync('examples/materials/orders.csv'))
    const { taskId } = send({
      kind: 'task.start',
      agentId: 'default',
      text: '/表格 华东',
      files: [file.id],
    }) as { taskId: string }
    await until(() => work.item(taskId).task.status === 'done')
    const report = work.item(taskId).artifacts[0]!
    assert.equal(readWorkbook(readEdition(db, taskId, report.id, 1))[8]![5], '2350')
    send({ kind: 'task.send', taskId, text: '/海报 晚风音乐会\n周六 19 点' })
    await until(() => work.item(taskId).task.status === 'done')
    const artifactId = work.item(taskId).artifacts[0]!.id
    const original = readEdition(db, taskId, artifactId, 1)
    const parsed = canvasSchema.parse(JSON.parse(original.toString()))
    const title = parsed.layers.find((l) => l.id === 'title')
    assert.ok(title?.type === 'text')
    title.text = '夏夜 & 朋友'
    const action = {
      kind: 'artifact.edit',
      taskId,
      artifactId,
      text: JSON.stringify(parsed),
      version: 1,
    } as const
    send({ kind: 'artifact.note', taskId, artifactId, version: 1, anchor: 'title', text: '换一个名字' })
    send(action)
    assert.throws(() => send(action), /更新/)
    assert.deepEqual(readEdition(db, taskId, artifactId, 1), original)
    assert.deepEqual(JSON.parse(readEdition(db, taskId, artifactId, 2).toString()), parsed)
    assert.match(toSvg(parsed), /夏夜 &amp; 朋友/)
    assert.equal(work.item(taskId).artifacts[0]!.notes[0]!.version, 1)
    title.text = '草稿的名字'
    const copy = send({ ...action, asCopy: true, text: JSON.stringify(parsed) })
    assert.notEqual(copy.entityId, artifactId)
    const result = db.require('artifacts', copy.entityId!)
    assert.equal(result.version, 1)
    assert.match(result.name, /副本.*\.cw\.json$/)
    assert.deepEqual(result.notes, [])
    assert.deepEqual(result.derivedFrom, {
      artifactId,
      version: 1,
      resource: db.require('artifacts', artifactId).editions[0]!.resource,
    })
    assert.deepEqual(JSON.parse(readEdition(db, taskId, result.id, 1).toString()), parsed)
    assert.throws(() => send({ ...action, artifactId: report.id, asCopy: true }), /下载原件/)
    assert.throws(() => send({ ...action, version: 9, asCopy: true }), /海报版本/)
    assert.equal(db.require('artifacts', artifactId).version, 2)
  } finally {
    await runtime.close()
    db.close()
  }
})

test('a rejected stale text save remains eligible for a separate, replay-safe copy of the visible version', async (t) => {
  const db = new Store(temp(t))
  const work = new Work(db, catalogFor(createModels()))
  const runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
  })
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const taskId = send({ kind: 'task.start', agentId: 'default', text: '/笔记 交接\n周日轮休' }).taskId!
  await until(() => work.item(taskId).task.status === 'done')
  const original = work.item(taskId).artifacts[0]!
  const artifactId = original.id
  const change = {
    kind: 'artifact.edit',
    taskId,
    artifactId,
    version: 1,
    text: '# 交接\n周六轮休',
  } as const
  send(change)
  const draft = { ...change, text: '# 交接\n周二轮休' }
  assert.throws(() => send(draft), /更新/)
  const cmd = envelope(db.identity, { ...draft, asCopy: true })
  const accepted = work.dispatch(localOwner, cmd)
  assert.deepEqual(work.dispatch(localOwner, cmd), accepted)
  const copy = db.require('artifacts', accepted.entityId!)
  assert.equal(copy.derivedFrom?.resource.id, original.editions[0]!.resource.id)
  assert.equal(copy.kind, 'markdown')
  assert.notEqual(copy.id, artifactId)
  assert.match(copy.name, /副本.*\.md$/)
  assert.equal(copy.version, 1)
  assert.equal(work.item(taskId).artifacts.length, 2)
  assert.equal(readEdition(db, taskId, artifactId, 2).toString(), change.text)
  assert.equal(readEdition(db, taskId, copy.id, 1).toString(), draft.text)
  const note = {
    kind: 'artifact.note',
    taskId,
    artifactId,
    version: 1,
    anchor: '轮休',
    text: '旧稿里的周日需要核对',
  } as const
  send(note)
  assert.equal(db.require('artifacts', artifactId).notes[0]?.version, 1)
  assert.throws(() => send({ ...note, version: 3 }), /版本/)
  const wrongTask = send({ kind: 'task.start', agentId: 'default', text: '/笔记 第二份' }).taskId!
  assert.throws(() => send({ ...draft, taskId: wrongTask, asCopy: true }), /本任务/)
  assert.throws(() => send({ ...draft, version: 3, asCopy: true }), /版本/)
})
