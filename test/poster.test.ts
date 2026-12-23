import test from 'node:test'
import assert from 'node:assert/strict'
import { unzipSync, zipSync } from 'fflate'
import { createCanvas } from '@napi-rs/canvas'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { Client } from '../src/protocol/client.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { canvasSchema, type Canvas } from '../src/protocol/design.ts'
import { startHost } from '../src/host/server.ts'
import { temp, until } from './helpers.ts'

function tile(color: string) {
  const canvas = createCanvas(180, 100)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 180, 100)
  return canvas.toBuffer('image/png')
}
test('photos retain identity across edits, disjoint saves, directory publication and a different installation', async (t) => {
  const start = async () => {
    const host = await startHost({ root: temp(t), port: 0, modelEnv: { CW_OFFLINE: '1' } })
    t.after(() => host.close())
    const api = new Client(host.url, host.secret)
    const home = await api.home()
    const send = (a: Action) => api.dispatch(envelope(home, a))
    const project = async (id: string) => {
      const file = await until(async () => (await api.item(id)).artifacts[0])
      const bytes = await api.download(file.editions.at(-1)!.resource.id)
      return { file, doc: canvasSchema.parse(JSON.parse(Buffer.from(bytes).toString())) }
    }
    return { api, send, project }
  }
  const { api, send, project } = await start()
  const [blue, red, green] = await Promise.all(
    ['#163ccb', '#bb1144', '#1c975b'].map((c) => api.upload('同名.png', tile(c))),
  )
  const taskId = (
    await send({
      kind: 'task.start',
      agentId: 'default',
      text: '/海报 沿海\n小城纪行',
      files: [blue!.id, red!.id],
      required: 'design',
    })
  ).taskId!
  const { doc, file } = await project(taskId)
  assert.equal(doc.format, 'cw.canvas.2')
  const imgs = (doc: Canvas) => doc.layers.filter((l) => l.type === 'image')
  assert.deepEqual(
    imgs(doc).map((x) => x.source.hash),
    [blue!.hash, red!.hash],
  )
  const original = await api.downloadBundle(file.id, 1)
  const put = (doc: Canvas, version = 1) =>
    send({ kind: 'artifact.edit', taskId, artifactId: file.id, version, text: JSON.stringify(doc) })
  const title = structuredClone(doc)
  title.layers.find((l) => l.type === 'text')!.text = '只改标题'
  assert.equal((await put(title)).revision, 2)
  const swap = structuredClone(doc)
  const { id, hash, mime, name } = green!
  imgs(swap)[1]!.source = { id, hash, mime, name }
  assert.equal((await put(swap)).revision, 3)
  const latest = await project(taskId)
  assert.equal(latest.doc.layers.find((l) => l.type === 'text')!.text, '只改标题')
  const conflict = structuredClone(doc)
  conflict.layers.find((l) => l.type === 'text')!.text = '另一端覆盖'
  await assert.rejects(put(conflict), /已修改|冲突|已更新/)
  const invalid = structuredClone(latest.doc)
  imgs(invalid)[0]!.source.hash = red!.hash
  await assert.rejects(put(invalid, 3), /素材|图片/)
  assert.equal((await project(taskId)).file.version, 3)
  const extracted = unzipSync(await api.downloadBundle(file.id, 3))
  assert.deepEqual(
    Object.keys(extracted).sort(),
    ['project.json', 'media/' + blue!.hash, 'media/' + green!.hash].sort(),
  )
  assert.ok(unzipSync(original)['media/' + red!.hash])
  const dir = temp(t)
  const root = await api.addRoot(dir)
  const published = await send({
    kind: 'artifact.publish',
    version: 3,
    taskId,
    artifactId: file.id,
    rootId: root.id,
    path: '沿海.cw.zip',
  })
  assert.equal((await api.publication(published.publicationId!)).current, 'matching')
  const copy = readFileSync(join(dir, '沿海.cw.zip'))
  assert.deepEqual(unzipSync(copy), extracted)
  const other = await start()
  const reopen = async (data: Uint8Array) => {
    const ref = await other.api.upload('旅行.cw.zip', data)
    const receipt = await other.send({
      kind: 'task.start',
      agentId: 'default',
      text: '',
      files: [ref.id],
    })
    return until(async () => {
      const item = await other.api.item(receipt.taskId!)
      return !item.task.active && item
    })
  }
  const restored = await reopen(copy)
  assert.equal(restored.turns[0]?.status, 'done')
  assert.deepEqual((await other.project(restored.task.id)).doc, latest.doc)
  const broken = await reopen(
    zipSync({ ...extracted, ['media/' + green!.hash]: tile('black') }, { level: 0 }),
  )
  assert.equal(broken.turns[0]?.status, 'failed')
  assert.equal(broken.artifacts.length, 0)
})

test('Pi can replace only a requested photo after a hand edit, with a verified archive for the new turn', async (t) => {
  const { chatService } = await import('./fixtures/chat-service.ts')
  const { createHash } = await import('node:crypto')
  let artifactId = ''
  const service = await chatService((_body, index) => {
    if (index === 0)
      return { tool: 'create_poster', args: { title: '夜行', caption: '相册', photos: ['1', '2'] } }
    if (index === 2)
      return { tool: 'replace_photo', args: { artifactId, version: 2, photo: 1, source: '1' } }
    return { text: '已完成本次海报编辑。' }
  })
  t.after(() => service.close())
  const host = await startHost({
    root: temp(t),
    port: 0,
    modelEnv: { CW_BASE_URL: service.baseUrl, CW_MODEL: service.model, CW_OLLAMA: '0', CW_VISION: '1' },
  })
  t.after(() => host.close())
  const api = new Client(host.url, host.secret)
  const home = await api.home()
  const send = (a: Action) => api.dispatch(envelope(home, a))
  const files = await Promise.all(
    ['blue', 'red', 'green'].map((color) => api.upload('test.png', tile(color))),
  )
  const taskId = (
    await send({
      kind: 'task.start',
      agentId: 'default',
      text: '请用照片制作海报',
      files: files.slice(0, 2).map((r) => r.id),
      required: 'design',
    })
  ).taskId!
  async function read(version: number) {
    const task = await until(async () => {
      const v = await api.item(taskId)
      return !v.task.active && v
    })
    const turn = task.turns.at(-1)!
    assert.equal(turn.status, 'done', turn.error)
    const art = task.artifacts.find((a) => a.kind === 'design')!
    artifactId = art.id
    assert.equal(art.version, version)
    assert.equal(turn.verified?.version, version)
    const bundle = await api.downloadBundle(art.id, version)
    assert.equal(turn.verified?.archive?.hash, createHash('sha256').update(bundle).digest('hex'))
    assert.equal(turn.verified?.archive?.name, '夜行.cw.zip')
    return canvasSchema.parse(JSON.parse(Buffer.from(unzipSync(bundle)['project.json']!).toString()))
  }
  const first = await read(1)
  first.layers.find((l) => l.type === 'text')!.text = '人工标题'
  await send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: JSON.stringify(first) })
  await send({
    kind: 'task.send',
    taskId,
    files: [files[2]!.id],
    required: 'design',
    text: '只替换海报第一张照片',
  })
  const next = await read(3)
  const layer = first.layers.find((l) => l.type === 'image')!
  const { id, hash, mime, name } = files[2]!
  layer.source = { id, hash, mime, name }
  assert.deepEqual(next, first)
})
