import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { makeText, writeDocument } from '../src/host/files/actions.ts'
import { readResource, stash } from '../src/host/files/resources.ts'
import { preview, renderOffice } from '../src/host/files/documents.ts'
import { officeParts } from '../src/host/files/tables.ts'
import { temp } from './helpers.ts'

function setup(t: TestContext) {
  const root = temp(t)
  const db = new Store(root)
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const exec = (a: Action) => work.execute(localOwner, envelope(db.identity, a), () => {})
  const receipt = send({
    kind: 'task.start',
    agentId: 'default',
    text: '材料',
    model: 'workbench',
    required: 'word',
  })
  const job = { turnId: receipt.turnId!, taskId: receipt.taskId!, attempt: 1 }
  return { db, work, job, send, exec, taskId: job.taskId }
}
const body =
  '# 青山 & 田野\n## 本月\n收入 **2350**，可见字面量 &lt; 和 < 3。\n\n| 样本 | 金额 |\n|----|---:|\n|上海|1500|\n|杭州|850|'
test('a required Office delivery produces editable native objects and replays the identical intent only once', async (t) => {
  const { work, db, job, taskId } = setup(t)
  for (let i = 0; i < 2; i++) await writeDocument(work, job, '记录.md', body)
  const docs = work.item(taskId).artifacts
  assert.equal(docs.length, 1)
  assert.equal(docs[0]!.name, '记录.docx')
  const file = docs[0]!.editions[0]!.resource
  const text = await preview(db, file)
  assert.ok(text.kind === 'text')
  assert.match(text.text, /青山 & 田野/)
  assert.match(text.text, /&lt; 和 < 3/)
  assert.match(
    officeParts(readResource(db, file), (n) => n === 'word/document.xml')['word/document.xml']!,
    /<w:tbl>/,
  )
  work.finish(job.turnId, { status: 'done', reply: '交付' }, job.attempt)
  assert.equal(work.item(taskId).turns[0]?.verified?.hash, file.hash)
})

test('historical source is pinned, output verified, conflicting edits can branch with their own bytes', async (t) => {
  const { work, db, job, taskId, send, exec } = setup(t)
  makeText(work, job, '记录.md', body)
  const original = work.item(taskId).artifacts[0]!
  send({ kind: 'artifact.edit', taskId, artifactId: original.id, version: 1, text: '新版' })
  const cmd = envelope(db.identity, {
    kind: 'office.export',
    taskId,
    artifactId: original.id,
    version: 1,
    format: 'pptx',
  })
  const exported = await work.execute(localOwner, cmd, () => {})
  assert.deepEqual(await work.execute(localOwner, cmd, () => {}), exported)
  const doc = db.require('artifacts', exported.entityId!)
  assert.equal(doc.derivedFrom?.version, 1)
  const file = doc.editions[0]!.resource
  const text = await preview(db, file)
  assert.ok(text.kind === 'text')
  assert.match(text.text, /杭州/)
  const xml = officeParts(readResource(db, file), (n) => n.endsWith('slide2.xml'))
  assert.match(Object.values(xml)[0]!, /<a:tbl>/)
  const upload = (bytes: Uint8Array) =>
    db.write(() => db.put('resources', stash(db, file.name, bytes))).id
  const update = {
    kind: 'office.save',
    taskId,
    source: file.id,
    base: { artifactId: doc.id, version: 1 },
  } as const
  await assert.rejects(exec({ ...update, result: upload(Buffer.from('bad data')) }), /文档/)
  const result = upload(await renderOffice('二版', Buffer.from('新收入 2600 元'), 'pptx'))
  const command = envelope(db.identity, { ...update, result })
  await assert.rejects(
    work.execute(localOwner, command, () => {
      throw new Error('revoked')
    }),
    /revoked/,
  )
  assert.equal(db.require('artifacts', doc.id).version, 1)
  const receipts = await Promise.all([1, 2].map(() => work.execute(localOwner, command, () => {})))
  assert.deepEqual(receipts[0], receipts[1])
  assert.equal(db.require('artifacts', doc.id).version, 2)
  const alt = upload(await renderOffice('分支', Buffer.from('新收入 2800 元'), 'pptx'))
  await assert.rejects(exec({ ...update, result: alt }), /另存/)
  const copy = await exec({ ...update, result: alt, base: undefined })
  assert.notEqual(copy.entityId, doc.id)
  assert.equal(db.require('artifacts', copy.entityId!).editions[0]?.resource.id, alt)
  assert.equal(db.require('artifacts', doc.id).editions[1]?.resource.id, result)
})

test('tall tables repeat a header and preserve every row across slides, impossible rows fail explicitly', async () => {
  const table = '# 盘点\n## 库存\n\n|型号|库位|\n|---|---|\n'
  const data = await renderOffice(
    '盘点.md',
    Buffer.from(table + Array.from({ length: 43 }, (_, i) => '|SKU-' + i + '!|A区|').join('\n')),
    'pptx',
  )
  const xml = Object.values(officeParts(data, (s) => /^ppt\/slides\/slide\d+\.xml$/.test(s)))
  assert.ok(xml.length > 4)
  assert.equal(xml.filter((s) => s.includes('型号')).length, xml.length - 1)
  for (let i = 0; i < 43; i++) assert.equal(xml.join('').split('SKU-' + i + '!').length, 2)
  await assert.rejects(
    renderOffice('盘点.md', Buffer.from(table + '|X|' + '甲'.repeat(1200) + '|'), 'pptx'),
    /整页/,
  )
})

test('a fork resolves the provenance of an exported edition locally, an earlier boundary leaves later deliverables behind', async (t) => {
  const { work, db, taskId, job, send, exec } = setup(t)
  await writeDocument(work, job, '起点.docx', '起点')
  work.finish(job.turnId, { status: 'done', reply: '起点' }, 1)
  const next = send({ kind: 'task.send', taskId, text: '新文稿' }).turnId!
  makeText(work, { ...job, turnId: next }, '四月.md', body)
  work.finish(next, { status: 'done', reply: '四月' }, 1)
  const source = work.item(taskId).artifacts.find((a) => a.name === '四月.md')!
  await exec({ kind: 'office.export', taskId, artifactId: source.id, version: 1, format: 'docx' })
  const fork = send({ kind: 'task.branch', taskId, mode: 'fork' }).taskId!
  const files = db.list('artifacts', 'AND parent=?', fork)
  const local = files.find((a) => a.name === '四月.md')!
  const exported = files.find((a) => a.name === '四月.docx')!
  assert.notEqual(source.id, local.id)
  assert.equal(exported.derivedFrom?.artifactId, local.id)
  assert.equal(exported.derivedFrom?.resource.id, local.editions[0]?.resource.id)
  const before = send({ kind: 'task.branch', taskId, mode: 'fork', fromTurn: job.turnId }).taskId!
  assert.deepEqual(
    db.list('artifacts', 'AND parent=?', before).map((a) => a.name),
    ['起点.docx'],
  )
})

test('recognize rectangular two-line and longer pipe tables without losing formatting or reinterpreting code', async () => {
  const source =
    '# 华东订单复核\n## 明细\n| 项目 | 金额 |\n| **软件** | 1500 元 |\n| 服务 | 850 元 |\n\n## 合计\n| 项目 | 金额 |\n| 净额 | 2350 元 |\n\n```\n| a | b |\n| 1 | 2 |\n```\n\n| 左 | 右 |\n| 123 | 456 | 789 |'
  const file = await renderOffice('明细', Buffer.from(source), 'pptx')
  const xml = Object.values(officeParts(file, (n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))).join('')
  assert.equal(xml.match(/<a:tbl>/g)?.length, 2)
  assert.match(xml, /软件/)
  assert.match(xml, /850 元/)
  assert.match(xml, /2350 元/)
  assert.match(xml, /\| a \| b \|/)
  assert.match(xml, /\| 123 \| 456 \| 789 \|/)
})
