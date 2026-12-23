import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  symlinkSync,
  readdirSync,
} from 'node:fs'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { temp, until } from './helpers.ts'

test('save a pinned edition once, keep external edits, refuse traversal and never recreate a manually removed delivery on replay', async (t) => {
  const root = temp(t),
    folder = temp(t)
  const host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  t.after(() => host.close())
  const api = new Client(host.url, host.secret)
  const home = await api.home()
  const send = (a: Action, id?: string) => api.dispatch(envelope(home, a, id))
  const rootId = (await api.addRoot(folder)).id
  const taskId = (await send({ kind: 'task.start', agentId: 'default', text: '/笔记 活动\n初稿' }))
    .taskId!
  const first = await until(async () => (await api.item(taskId)).artifacts[0])
  const artifactId = first.id
  const attach = { kind: 'task.roots', taskId, revision: 0, roots: [rootId] } as const
  await send({ ...attach, roots: [rootId] })
  await assert.rejects(send({ ...attach, roots: [] }), /目录已更新/)
  await send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: '新稿' })
  const doc = {
    kind: 'artifact.publish',
    taskId,
    artifactId,
    version: 1,
    rootId,
    path: 'out/brief.md',
  } as const
  mkdirSync(join(folder, 'out'))
  const file = join(folder, doc.path)
  const batch = await Promise.all(Array.from({ length: 20 }, () => send(doc, 'one-publication')))
  const id = batch[0]!.publicationId!
  assert.deepEqual([...new Set(batch.map((x) => x.publicationId))], [id])
  assert.equal((await api.publications(artifactId)).length, 1)
  const receipt = await api.publication(id)
  assert.equal(receipt.current, 'matching')
  assert.equal(receipt.record.state, 'saved')
  const b = readFileSync(file)
  assert.match(b.toString(), /初稿/)
  assert.doesNotMatch(b.toString(), /新稿/)
  const same = await api.publication((await send(doc)).publicationId!)
  assert.equal(same.record.state, 'same')
  assert.equal(same.current, 'matching')
  writeFileSync(file, '在工作台之外修改过')
  assert.equal((await api.publication(id)).current, 'changed')
  assert.equal(
    (await api.publication((await send({ ...doc, version: 2 })).publicationId!)).record.state,
    'failed',
  )
  assert.equal(readFileSync(file, 'utf8'), '在工作台之外修改过')
  assert.deepEqual(Buffer.from(await api.download(first.editions[0]!.resource.id)), b)
  unlinkSync(file)
  assert.deepEqual(await send(doc, 'one-publication'), batch[0])
  assert.equal(existsSync(file), false)
  assert.equal((await api.publication(id)).current, 'unavailable')
  for (const path of [
    '../outside.md',
    '/absolute.md',
    'out/../../skip.md',
    'out/_.exe',
    'out/.hidden.md',
    'out/a:b.md',
    'out/PRN.md',
    'out//skip.md',
    'a\\b.md',
  ]) {
    await assert.rejects(send({ ...doc, path }), path)
  }
  if (process.platform !== 'win32') {
    const outside = temp(t)
    symlinkSync(outside, join(folder, 'sibling'))
    await assert.rejects(send({ ...doc, path: 'sibling/a.md' }))
    symlinkSync(join(outside, 'no.md'), file)
    assert.equal((await api.publication((await send(doc)).publicationId!)).record.state, 'failed')
    assert.deepEqual(readdirSync(outside), [])
    unlinkSync(file)
  }
  const competing = await Promise.all([send(doc), send({ ...doc, version: 2 })])
  const states = await Promise.all(competing.map((r) => api.publication(r.publicationId!)))
  assert.deepEqual(states.map((s) => s.record.state).sort(), ['failed', 'saved'])
  assert.deepEqual(readdirSync(join(folder, 'out')), ['brief.md'])
})

test('a process lost just after committing a save request leaves a checkable record, never an automatic file write', async (t) => {
  const root = temp(t),
    folder = temp(t)
  let host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  let api = new Client(host.url, host.secret)
  t.after(() => host.close())
  const home = await api.home()
  const rootId = (await api.addRoot(folder)).id
  const taskId = (
    await api.dispatch(
      envelope(home, { kind: 'task.start', agentId: 'default', text: '/笔记 日报\n保留这份结果' }),
    )
  ).taskId!
  const first = await until(async () => (await api.item(taskId)).artifacts[0])
  const cmd = envelope(home, {
    kind: 'artifact.publish',
    rootId,
    taskId,
    artifactId: first.id,
    version: 1,
    path: 'brief.md',
  })
  await host.close()
  const child = spawnSync(
    process.execPath,
    [resolve('test/fixtures/crash.ts'), root, 'publication', JSON.stringify(cmd)],
    { encoding: 'utf8', timeout: 9000 },
  )
  assert.equal(child.status, 78, child.stderr)
  host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  api = new Client(host.url, host.secret)
  const retried = await api.dispatch(cmd)
  const check = await api.publication(retried.publicationId!)
  assert.equal(check.record.state, 'unknown')
  assert.equal(check.current, 'unavailable')
  assert.deepEqual(readdirSync(folder), [])
  assert.equal((await api.publications(first.id)).length, 1)
})

test('only an unchanged owned new copy can return to storage. Restore is a separate no-overwrite save', async (t) => {
  const root = temp(t),
    dir = temp(t)
  const git = (...args: string[]) => {
    const p = spawnSync('git', args, { cwd: dir })
    assert.equal(p.status, 0, p.stderr.toString())
  }
  git('init', '-q')
  let host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  t.after(() => host.close())
  let api = new Client(host.url, host.secret)
  const home = await api.home()
  const send = (a: Action, id?: string) => api.dispatch(envelope(home, a, id))
  const rootId = (await api.addRoot(dir)).id
  const taskId = (
    await send({ kind: 'task.start', agentId: 'default', text: '/笔记 窗台\n日照 3 小时' })
  ).taskId!
  const artifactId = await until(async () => {
    const item = await api.item(taskId)
    return !item.task.active ? item.artifacts[0]?.id : undefined
  })
  const save = async (path: string) =>
    api.publication(
      (await send({ kind: 'artifact.publish', taskId, rootId, path, artifactId, version: 1 }))
        .publicationId!,
    )
  const path = '时间.md'
  const ref = await save(path)
  assert.ok(ref.recall)
  assert.equal((await save(path)).recall, undefined)
  const file = join(dir, path),
    bytes = readFileSync(file)
  const recall = {
    kind: 'artifact.recall',
    taskId,
    publicationId: ref.record.id,
    preview: ref.recall.token,
  } as const
  git('add', '--', path)
  assert.equal((await api.publication(ref.record.id)).recall, undefined)
  await assert.rejects(send(recall), /暂存/)
  git('rm', '-q', '--cached', '--', path)
  const old = join(dir, 'old.md')
  const fs = await import('node:fs')
  fs.renameSync(file, old)
  writeFileSync(file, bytes)
  await assert.rejects(send(recall), /仅可收回/)
  assert.deepEqual(readFileSync(file), bytes)
  const fresh = await save('新作.md')
  assert.ok(fresh.recall)
  const withdraw = { ...recall, publicationId: fresh.record.id, preview: fresh.recall.token }
  const receipt = await send(withdraw, 'recall-existing')
  const stored = await api.publication(receipt.publicationId!)
  assert.equal(stored.record.recall?.state, 'stored')
  assert.ok(!existsSync(join(dir, '新作.md')))
  assert.deepEqual(readFileSync(join(root, 'recalled-' + stored.record.recall!.id)), bytes)
  assert.equal((await save('新作.md')).current, 'matching')
  await host.close()
  host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  api = new Client(host.url, host.secret)
  await send(withdraw, 'recall-existing')
  await assert.rejects(send(withdraw), /仅可收回/)
  assert.deepEqual(readFileSync(join(dir, '新作.md')), bytes)
  const another = await save('待核.md')
  writeFileSync(join(dir, '待核.md'), '后续人工修改')
  await assert.rejects(
    send({ ...recall, publicationId: another.record.id, preview: another.recall!.token }),
    /仅可收回/,
  )
  assert.equal(readFileSync(join(dir, '待核.md'), 'utf8'), '后续人工修改')
})
