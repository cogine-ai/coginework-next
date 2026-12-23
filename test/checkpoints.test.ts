import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync, rmSync, renameSync } from 'node:fs'
import { repository } from './fixtures/repository.ts'
import { temp, until } from './helpers.ts'
import { agent } from './fixtures/agent.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { readEdition } from '../src/host/files/artifacts.ts'

test('each interval starts at the existing dirty tree and survives a host restart while awaiting a decision', async (t) => {
  const dir = temp(t)
  const { git, write, folder } = repository(dir)
  const head = git('rev-parse', 'HEAD')
  const index = readFileSync(join(dir, '.git/index'))
  const a = await agent(t, (_, i) => {
    if (!i) return { tool: 'ask_user', args: { question: '是否继续记录？' } }
    if (i === 2) {
      write('用户本轮又改为 77')
      writeFileSync(join(folder, '清单.txt'), '确认单\n')
      rmSync(join(folder, '客户1 报价.txt'))
    }
    return { text: '观察完毕' }
  })
  const root = connectRoot(a.db, folder)
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '核对工作目录的改动',
    roots: [root.id],
  }).taskId!
  const item = () => a.work.item(taskId)
  await until(() => item().task.status === 'waiting')
  const turn = item().turns[0]!
  write('保留 75')
  await a.restart()
  assert.equal(a.calls.length, 1)
  assert.equal(item().task.status, 'waiting')
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: turn.id,
    requestId: turn.requests[0]!.id,
    answer: '继续',
    revision: 0,
  })
  const first = await a.result(taskId)
  const initial = first.workspace?.[0]
  assert.equal(initial?.before, head)
  assert.equal(initial?.files.length, 1)
  const patch = readResource(a.db, initial!.files[0]!.patch!).toString()
  assert.match(patch, /-当前 63\n\+保留 75/)
  assert.doesNotMatch(patch, /报价 42|暂存 57|备注一|非公开|目录以外/)
  a.send({ kind: 'task.send', taskId, text: '再查一轮' })
  const second = await a.result(taskId)
  const subsequent = second.workspace![0]!.files
  assert.equal(subsequent.length, 3)
  const changes = subsequent.map((f) => readResource(a.db, f.patch!).toString()).join('\n')
  assert.match(changes, /-保留 75\n\+用户本轮又改为 77/)
  assert.match(changes, /\+确认单/)
  assert.match(changes, /-不要混入其他文件/)
  assert.equal(readResource(a.db, initial!.files[0]!.patch!).toString(), patch)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(readFileSync(join(dir, '.git/index')), index)
})
test('undo one assistant interval appends a new edition, retaining prior user edits and refusing stale undo', async (t) => {
  let id = ''
  const a = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name: '班次.md', body: '班次 3' } }
    if (i === 2) return { tool: 'read_material', args: { source: id } }
    if (i === 3)
      return {
        tool: 'edit_document',
        args: { artifactId: id, version: 2, edits: [{ before: '班次 3', after: '班次 4' }] },
      }
    return { text: '已更新' }
  })
  const taskId = a.send({ kind: 'task.start', agentId: 'default', text: '新建班次记录' }).taskId!
  await a.result(taskId)
  const artifact = () => a.work.item(taskId).artifacts[0]!
  id = artifact().id
  a.send({ kind: 'artifact.edit', taskId, artifactId: id, version: 1, text: '班次 3\n地勤手签' })
  a.send({ kind: 'task.send', taskId, text: '班次改成 4' })
  const updated = await a.result(taskId)
  assert.equal(artifact().version, 3)
  const undo = {
    kind: 'artifact.undo' as const,
    taskId,
    artifactId: id,
    version: 3,
    turnId: updated.id,
  }
  const receipt = a.send(undo)
  assert.equal(receipt.revision, 4)
  assert.equal(readEdition(a.db, taskId, id, 4).toString(), '班次 3\n地勤手签')
  assert.match(readEdition(a.db, taskId, id, 3).toString(), /班次 4/)
  assert.throws(() => a.send(undo), /版本/)
  assert.throws(() => a.send({ ...undo, version: 4 }), /本轮/)
})

test('clean-to-dirty changes compare against the original blob under a nested root', async (t) => {
  const dir = temp(t)
  const { git, write, folder, name } = repository(dir)
  git('add', '--', join(folder, name))
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'start')
  const app = await agent(t, () => {
    write('第二班 95')
    return { text: '完成巡查' }
  })
  const root = connectRoot(app.db, folder)
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    text: '巡查本轮变更',
  }).taskId!
  const t1 = await app.result(taskId)
  const change = t1.workspace![0]!.files.find((f) => f.path === name)!
  assert.equal(change.status, 'modified')
  assert.match(readResource(app.db, change.patch!).toString(), /-当前 63\n\+第二班 95/)
})

test('startup parks stale active records, respects live ownership and does not wake detached work', async (t) => {
  const a = await agent(t, () => ({ text: '已回复' }))
  const id = a.send({ kind: 'task.start', agentId: 'default', text: '短问题' }).taskId!
  const first = await a.result(id)
  a.db.write(() => {
    a.db.turn({ ...first, id: 'orphan-previous', status: 'running', finished: undefined })
  })
  assert.equal(a.work.current({ turnId: 'orphan-previous', attempt: 1, taskId: id }), undefined)
  await a.restart()
  assert.equal(a.calls.length, 1)
  assert.equal(a.db.require('turns', 'orphan-previous').status, 'stopped')
  assert.equal(a.work.item(id).task.status, 'done')
  const { openRuntime } = await import('../src/host/runtime/index.ts')
  await assert.rejects(openRuntime(a.work), /运行时/)
})

test('a bounded dirty snapshot never treats an unobserved path as removed or reverted', async (t) => {
  const { folder } = repository(temp(t))
  const name = 'zzz-owner.txt'
  writeFileSync(join(folder, name), '一直存在')
  const a = await agent(t, () => {
    for (let i = 0; i < 75; i++) writeFileSync(join(folder, 'aaa-' + i + '.txt'), '新记录')
    return { text: '已记录目录变化。' }
  })
  const root = connectRoot(a.db, folder)
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    text: '查看本轮的目录变化。',
  }).taskId!
  const interval = (await a.result(id)).workspace![0]!
  assert.equal(interval.limited, true)
  assert.equal(interval.files.find((f) => f.path === name)?.status, 'unavailable')
  assert.equal(interval.files.find((f) => f.path === name)?.patch, undefined)
})

test('an observed rename offers a copy and corresponding path but never grants an undo on human work', async (t) => {
  const { folder } = repository(temp(t))
  const name = '临时说明.md',
    to = '服务说明.md'
  writeFileSync(join(folder, name), '一份人写的补充说明。\n')
  const a = await agent(t, () => {
    renameSync(join(folder, name), join(folder, to))
    return { text: '目录里有一处变动。' }
  })
  const root = connectRoot(a.db, folder)
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    text: '查看目录变更',
  }).taskId!
  const turn = await a.result(id)
  const files = turn.workspace?.[0]?.files
  const gone = files?.find((f) => f.path === name)!
  assert.equal(gone.status, 'removed')
  assert.equal(gone.counterpart, to)
  assert.equal(files?.find((f) => f.path === to)?.counterpart, name)
  assert.ok(gone.beforeFile)
  await a.restart()
  assert.equal(readResource(a.db, gone.beforeFile).toString(), '一份人写的补充说明。\n')
  assert.throws(() => a.work.previewOriginal(id, turn.id, gone.beforeFile!.id))
  assert.equal(readFileSync(join(folder, to), 'utf8'), '一份人写的补充说明。\n')
})
