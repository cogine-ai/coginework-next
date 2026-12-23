import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync, mkdirSync } from 'node:fs'
import { unzipSync, zipSync } from 'fflate'
import { cutSchema } from '../src/protocol/cut.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { startHost } from '../src/host/server.ts'
import { temp, until } from './helpers.ts'
import { canRender, frame, footage, tone } from './fixtures/media.ts'
import { receipt } from './fixtures/receipt.ts'

test('a second clip replacement preserves the first clip and merges an independent subtitle, rejecting overlapping edits', async (t) => {
  const root = temp(t)
  const host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  t.after(() => host.close())
  const api = new Client(host.url, host.secret)
  const home = await api.home()
  const files = await Promise.all(['A', 'B', 'C'].map((name) => api.upload(name + '.png', receipt())))
  const send = (a: Action) => api.dispatch(envelope(home, a))
  const taskId = (
    await send({
      kind: 'task.start',
      text: '/剪辑 活动\n片头\n原字幕',
      agentId: 'default',
      files: files.slice(0, 2).map((f) => f.id),
    })
  ).taskId!
  const first = await until(async () => (await api.item(taskId)).artifacts[0])
  const project = async () =>
    cutSchema.parse(
      JSON.parse(
        Buffer.from(
          await api.download((await api.item(taskId)).artifacts[0]!.editions.at(-1)!.resource.id),
        ).toString(),
      ),
    )
  const { clips } = await project()
  const parts = { kind: 'cut.edit', taskId, artifactId: first.id, version: 1 } as const
  const change = (value: Partial<(typeof clips)[number]>) =>
    send({ ...parts, clips: [clips[0]!, { ...clips[1]!, ...value }] })
  await change({ caption: '手工字幕要保留' })
  await change({ source: files[2]!.id })
  const saved = await project()
  assert.deepEqual(saved.clips[0], clips[0])
  assert.deepEqual(saved.clips[1], { ...clips[1]!, caption: '手工字幕要保留', source: files[2]!.id })
  await assert.rejects(change({ caption: '覆盖别人的修改' }), /第 2 段的字幕/)
  await assert.rejects(change({ source: files[0]!.id }), /素材/)
  await assert.rejects(change({ startMs: 600 }), /入点/)
  assert.deepEqual(await project(), saved)
  const zip = unzipSync(await api.downloadBundle(first.id, 3))
  assert.equal(Object.keys(zip).length, 2, 'identical content is bundled once')
  delete zip['media/' + saved.assets[0]!.hash]
  const broken = await api.upload('bad.cwcut.zip', zipSync(zip, { level: 0 }))
  const testId = (await send({ kind: 'task.start', agentId: 'default', files: [broken.id], text: '' }))
    .taskId!
  const result = await until(async () => {
    const item = await api.item(testId)
    return !item.task.active && item
  })
  assert.match(result.turns[0]!.error!, /缺失/)
  assert.deepEqual(result.artifacts, [])
})

test(
  'two real videos and sound: render, pack, restore on an empty host, edit, decode and verify the output',
  { skip: !canRender, timeout: 40000 },
  async (t) => {
    const dir = temp(t)
    const open = (root: string) => startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
    let host = await open(temp(t))
    let api = new Client(host.url, host.secret)
    let home = await api.home()
    t.after(() => host.close())
    const send = (a: Action) => api.dispatch(envelope(home, a))
    const a = await api.upload('first.mp4', footage(dir, 'first.mp4', '0x155999', 440))
    const b = await api.upload('old.mp4', footage(dir, 'old.mp4', '0xc14e36', 554))
    const c = await api.upload('new.mp4', footage(dir, 'new.mp4', '0x26845a', 880))
    const create = async (files: string[], text: string) => {
      const id = (await send({ kind: 'task.start', agentId: 'default', text, files })).taskId!
      const item = await until(async () => {
        const item = await api.item(id)
        return !item.task.active && item
      })
      assert.equal(item.task.status, 'done', item.turns.at(-1)?.error)
      return item.artifacts[0]!
    }
    const first = await create([a.id, b.id], '/剪辑 片段校验\n第一段 · 原始素材\n第二段 · 手工字幕')
    const read = async (id: string) =>
      cutSchema.parse(JSON.parse(Buffer.from(await api.download(id)).toString()))
    const original = await read(first.editions[0]!.resource.id)
    await send({
      kind: 'cut.edit',
      taskId: first.taskId,
      artifactId: first.id,
      version: 1,
      clips: original.clips.map((v, i) => ({ ...v, source: i ? c.id : a.id, durationMs: 1200 })),
    })
    const content = await api.downloadBundle(first.id, 2)
    const archive = unzipSync(content)
    assert.ok(!archive['media/' + b.hash])
    assert.ok(archive['media/' + a.hash] && archive['media/' + c.hash])
    await host.close()
    host = await open(temp(t))
    api = new Client(host.url, host.secret)
    home = await api.home()
    assert.equal(home.tasks.length, 0)
    const zipped = await api.upload('交付.cwcut.zip', content)
    const copied = await create([zipped.id], '')
    const restored = await read(copied.editions[0]!.resource.id)
    assert.equal(restored.clips[1]!.caption, '第二段 · 手工字幕')
    await send({
      kind: 'cut.edit',
      taskId: copied.taskId,
      artifactId: copied.id,
      version: 1,
      clips: restored.clips.map((v, i) => (i ? v : { ...v, caption: '第一段 · 重新打开' })),
    })
    const target = (await api.item(copied.taskId)).artifacts[0]!.editions[1]!.resource
    await send({ kind: 'task.send', taskId: copied.taskId, text: '/导出短片', files: [target.id] })
    const settled = await until(
      async () => {
        const item = await api.item(copied.taskId)
        return !item.task.active && item
      },
      'render result',
      22000,
    )
    assert.equal(settled.task.status, 'done', settled.turns.at(-1)?.error)
    const movie = settled.artifacts.find((v) => v.kind === 'video')!.editions[0]!.resource
    const mp4 = await api.download(movie.id)
    const path = join(dir, 'final.mp4')
    writeFileSync(path, mp4)
    const blue = frame(path, 0.6),
      green = frame(path, 1.8)
    assert.ok(blue[2]! > blue[1]! && blue[2]! > blue[0]!)
    assert.ok(green[1]! > green[0]! && green[1]! > green[2]!)
    assert.ok(
      green.subarray(1280 * 610 * 3).some((value) => value > 220),
      'caption glyphs are present in the bottom band',
    )
    assert.ok(Math.abs(tone(path, 0.3) - 440) < 8)
    assert.ok(Math.abs(tone(path, 1.5) - 880) < 8)
    const response = await fetch(host.url + api.asset(movie.id, true), {
      headers: { authorization: 'Bearer ' + host.secret, range: 'bytes=12-44' },
    })
    assert.equal(response.status, 206)
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), mp4.slice(12, 45))
    if (process.env.CW_EVIDENCE) {
      const out = join(process.env.CW_EVIDENCE, 'cut')
      mkdirSync(out, { recursive: true })
      writeFileSync(join(out, 'reopened.cwcut.zip'), await api.downloadBundle(copied.id, 2))
      writeFileSync(join(out, 'final.mp4'), mp4)
      writeFileSync(
        join(out, 'probe.json'),
        JSON.stringify(
          {
            document: await read(target.id),
            frequency: [tone(path, 0.3), tone(path, 1.5)],
            size: mp4.length,
          },
          null,
          2,
        ),
      )
    }
  },
)

test('Pi can assemble a cut and then replace one selected source without owning the manual subtitle', async (t) => {
  const root = temp(t)
  let id = ''
  const { chatService } = await import('./fixtures/chat-service.ts')
  const service = await chatService((req, i) => {
    if (i === 0)
      return {
        tool: 'create_cut',
        args: {
          title: '核对',
          clips: [
            { source: '1', durationMs: 850, caption: '前' },
            { source: '2', durationMs: 620, caption: '后' },
          ],
        },
      }
    if (i === 2)
      return { tool: 'replace_clip', args: { artifactId: id, version: 2, segment: 2, source: '1' } }
    return { text: (req.messages.at(-1)?.content ?? '').slice(0, 80) }
  })
  const host = await startHost({
    root,
    port: 0,
    modelEnv: { CW_BASE_URL: service.baseUrl, CW_MODEL: service.model, CW_OLLAMA: '0', CW_VISION: '1' },
  })
  t.after(async () => {
    await host.close()
    await service.close()
  })
  const api = new Client(host.url, host.secret)
  const home = await api.home()
  const send = (a: Action) => api.dispatch(envelope(home, a))
  const files = await Promise.all(
    ['3852', '2864', '7409'].map((code) => api.upload('pic.png', receipt(code))),
  )
  const taskId = (
    await send({
      kind: 'task.start',
      agentId: 'default',
      text: '做成两段短片',
      files: files.slice(0, 2).map((f) => f.id),
    })
  ).taskId!
  const read = async () => {
    const task = await until(async () => {
      const item = await api.item(taskId)
      return !item.task.active && item
    })
    const project = task.artifacts.find((a) => a.kind === 'cut')!
    assert.equal(task.task.status, 'done', task.turns.at(-1)?.error)
    id = project.id
    return cutSchema.parse(
      JSON.parse(Buffer.from(await api.download(project.editions.at(-1)!.resource.id)).toString()),
    )
  }
  const first = await read()
  const captions = first.clips.map((c, i) => (i ? { ...c, caption: '手工调整且必须保留' } : c))
  await send({ kind: 'cut.edit', taskId, artifactId: id, version: 1, clips: captions })
  await send({
    kind: 'task.send',
    taskId,
    text: '换第二段，字幕别动',
    files: [files[2]!.id],
    required: 'cut',
  })
  const second = await read()
  assert.equal((await api.item(taskId)).turns.at(-1)?.verified?.version, 3)
  assert.deepEqual(second.clips[0], first.clips[0])
  assert.deepEqual(second.clips[1], { ...captions[1]!, source: files[2]!.id })
  if (canRender) {
    await send({ kind: 'cut.export', taskId, artifactId: id, version: 3 })
    const result = await until(
      async () => {
        const item = await api.item(taskId)
        return !item.task.active && item
      },
      'photo render',
      15000,
    )
    assert.equal(result.task.status, 'done', result.turns.at(-1)?.error)
    assert.ok(result.artifacts.some((a) => a.kind === 'video'))
    assert.equal(result.task.model, home.preferred)
  }
})
test(
  'a stopped render and an unreadable video never publish a partial movie',
  { skip: !canRender },
  async (t) => {
    const host = await startHost({ root: temp(t), port: 0, modelEnv: { CW_OFFLINE: '1' } })
    t.after(() => host.close())
    const api = new Client(host.url, host.secret)
    const home = await api.home()
    const send = (a: Action) => api.dispatch(envelope(home, a))
    const image = await api.upload('good.png', receipt())
    const bad = await api.upload('bad.mp4', Buffer.from('damaged'))
    const taskId = (
      await send({ kind: 'task.start', agentId: 'default', text: '/剪辑 未完', files: [image.id] })
    ).taskId!
    const project = await until(async () => (await api.item(taskId)).artifacts[0])
    const artifactId = project.id
    const first = cutSchema.parse(
      JSON.parse(Buffer.from(await api.download(project.editions[0]!.resource.id)).toString()),
    ).clips[0]!
    const render = (version: number) => send({ kind: 'cut.export', taskId, artifactId, version })
    const idle = () =>
      until(async () => {
        const item = await api.item(taskId)
        return !item.task.active && item
      })
    await send({
      kind: 'cut.edit',
      taskId,
      artifactId,
      version: 1,
      clips: [{ ...first, durationMs: 60000 }],
    })
    await render(2)
    const pending = await until(async () => {
      const turn = (await api.item(taskId)).turns.at(-1)!
      return turn.steps.some((step) => step.name === 'render_cut' && step.status === 'running') && turn
    })
    await send({ kind: 'run.stop', taskId, turnId: pending.id })
    const after = await idle()
    assert.equal(after.turns.at(-1)!.status, 'stopped')
    assert.equal(after.turns.at(-1)!.error, undefined)
    assert.equal(after.artifacts.length, 1)
    await send({
      kind: 'cut.edit',
      taskId,
      artifactId,
      version: 2,
      clips: [{ ...first, source: bad.id }],
    })
    await render(3)
    const end = await idle()
    assert.equal(end.turns.at(-1)!.status, 'failed')
    assert.match(end.turns.at(-1)!.error!, /解码|画面/)
    assert.equal(end.artifacts.length, 1)
    assert.equal(end.artifacts[0]!.version, 3)
    assert.ok(unzipSync(await api.downloadBundle(artifactId, 2))['media/' + image.hash])
  },
)
