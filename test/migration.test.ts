import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, symlinkSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { temp } from './helpers.ts'
import { readResource } from '../src/host/files/resources.ts'
import { resourceFor } from '../src/host/files/actions.ts'
import { fixture, visible, write, backedChat } from './fixtures/legacy.ts'
import { importCopy } from '../src/host/migration/import.ts'
import { Store, localOwner, digest } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { inputParts } from '../src/host/runtime/input.ts'
import { discoverModels } from '../src/host/runtime/models.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'

function snapshot(root: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((name) => {
      const path = join(root, name)
      return [name, statSync(path).isFile() ? digest(readFileSync(path)) : 'dir']
    })
}
test('original identities, visible boundaries, archived shadow, learned skills and paused jobs survive an idempotent import', async (t) => {
  const folder = temp(t),
    root = join(folder, 'new'),
    from = join(folder, 'old')
  const { file } = fixture(from, 'north')
  fixture(from, 'south')
  file('AGENTS.md', 'omit legacy working rules')
  const initial = snapshot(from)
  const config = { root, from, source: 'mac-old', space: '201' }
  const dry = importCopy(config)
  assert.equal(existsSync(root), false)
  assert.deepEqual(dry.added, {
    agents: 2,
    tasks: 8,
    turns: 6,
    partialTasks: 4,
    methods: 2,
    pausedSchedules: 2,
  })
  assert.equal(dry.notices.filter((n) => n.reason.includes('所属助手')).length, 2)
  assert.equal(dry.notices.filter((n) => n.reason.includes('周期计划')).length, 2)
  const apply = { ...config, apply: true }
  const result = importCopy(apply)
  assert.deepEqual(snapshot(from), initial)
  assert.deepEqual(result.mapping, dry.mapping)
  assert.equal(importCopy(config).unchanged, 14)
  assert.equal(importCopy(apply).unchanged, 14)
  const db = new Store(root)
  try {
    const work = new Work(db, await discoverModels({ CW_OFFLINE: '1' }))
    const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
    assert.throws(() => importCopy(apply), /已有主机/)
    const tasks = db.list('tasks')
    assert.equal(tasks.filter((t) => t.legacy?.remoteId === 'shared-id').length, 2)
    const identities = new Set(tasks.map((row) => row.agentId))
    assert.equal(identities.size, 2)
    assert.equal(db.list('roots').length, 0)
    assert.equal(
      db.list('schedules').every((s) => s.next === null && !s.enabled),
      true,
    )
    assert.equal(work.tick(Date.now() + 86400000), 0)
    assert.equal(
      db.list('agents').every((a) => a.memory === ''),
      true,
    )
    const body = JSON.stringify(db.sql.prepare('SELECT body FROM items').all())
    assert.deepEqual(db.list('guides'), [])
    for (const omitted of [
      'omit legacy working rules',
      'do not import',
      'not copied',
      '不可见',
      '隐藏的回退',
      'not for display',
    ])
      assert.ok(!body.includes(omitted))
    for (const origin of ['north', 'south']) {
      const id = result.mapping.find(
        (r) => r.kind === 'task' && r.agent === origin && r.original === 'shared-id',
      )!.id
      const item = work.item(id)
      assert.equal(item.turns.length, 1)
      assert.equal(item.turns[0]?.reply, '来源 ' + origin)
      assert.equal(item.task.archived, false)
      assert.equal(item.task.pinned, true)
      assert.equal(item.task.updated, 0)
      assert.deepEqual(item.task.roots, [])
      const side = tasks.find((t) => t.parent?.id === id)!
      assert.equal(side.agentId, item.task.agentId)
      assert.equal(side.archived, true)
      assert.equal(side.legacy?.partial, true)
      assert.equal(work.item(side.id).turns[1]?.status, 'stopped')
      const method = db.list('methods', 'AND parent=?', item.task.agentId)[0]!
      assert.equal(method.enabled, origin === 'north')
      assert.equal(method.instructions, '专属做法 ' + origin)
      assert.equal(method.revision, 8)
      assert.equal(method.legacy?.scopeId, 'team')
      assert.deepEqual(method.legacy?.channels, ['console'])
      assert.equal(db.require('versions', method.id + '_8').revision, 8)
      assert.throws(
        () => send({ kind: 'task.send', taskId: id, text: '不能在副本执行', whenBusy: 'queue' }),
        /分叉/,
      )
      const fork = send({ kind: 'task.branch', mode: 'fork', taskId: id }).taskId!
      const next = send({ kind: 'task.send', taskId: fork, text: '继续', whenBusy: 'queue' }).turnId!
      const input = await inputParts(work, db.require('turns', next))
      assert.equal(typeof input, 'string')
      assert.ok(String(input).includes('来源 ' + origin))
      assert.equal(work.item(id).turns.length, 1)
    }
  } finally {
    db.close()
  }
  file('display/shared-id.json', { display_turns: [visible('change', 'source edited')] })
  const retry = importCopy(apply)
  assert.equal(retry.conflicts, 1)
  assert.equal(retry.unchanged, 13)
  const reopened = new Store(root)
  try {
    assert.ok(!JSON.stringify(reopened.list('turns')).includes('source edited'))
  } finally {
    reopened.close()
  }
})

test('unsupported registry, overlap, aliases, partial log and memory opt-in are explicit', (t) => {
  const folder = temp(t),
    root = join(folder, 'target'),
    from = join(folder, 'source')
  const { dir, file } = fixture(from, 'north')
  file('AGENTS.md', '过长'.repeat(32769))
  const config = { root, from, source: 'example', space: 'A', apply: true }
  assert.throws(() => importCopy({ ...config, root: join(from, 'new') }), /互不包含/)
  file('sessions/console/default_console--one.rollout.jsonl', 'newer bytes')
  const elsewhere = join(folder, 'linked')
  write(elsewhere, { display_turns: [visible('link', 'outside')] })
  symlinkSync(elsewhere, join(dir, 'display', 'index.json'))
  const result = importCopy({ ...config, withMemory: true })
  assert.ok(result.notices.some((n) => n.reason.includes('符号链接')))
  assert.ok(result.notices.some((n) => n.record === 'north/AGENTS.md' && n.reason.includes('65,536')))
  assert.ok(result.notices.some((n) => n.reason.includes('边界')))
  assert.equal(result.added.partialTasks, 3)
  const db = new Store(root)
  try {
    assert.equal(db.list('agents').find((a) => a.id !== 'default')?.memory, '偏好 north\n\n备忘 north')
    assert.ok(!db.list('turns').some((t) => t.reply === 'outside'))
    assert.deepEqual(db.list('guides'), [])
  } finally {
    db.close()
  }
  file('chats.json', { version: 4, chats: [] })
  assert.throws(() => importCopy(config), /版本/)
})

test('mobile history excludes local directory and old session identifiers on all projections', async (t) => {
  const folder = temp(t),
    root = join(folder, 'new'),
    from = join(folder, 'old')
  const rules = '仅由本人查看的旧版资料'
  fixture(from, 'north').file('AGENTS.md', rules)
  write(join(from, 'workspaces', '.cache', 'index.json'), {})
  const result = importCopy({ root, from, source: 'demo', space: 'A', apply: true, withMemory: true })
  assert.ok(result.notices.some((n) => n.record === '.cache'))
  const id = result.mapping.find((m) => m.original === 'shared-id')!.id
  const { startHost } = await import('../src/host/server.ts')
  const { Client } = await import('../src/protocol/client.ts')
  const host = await startHost({
    root,
    port: 0,
    catalog: await discoverModels({ CW_OFFLINE: '1' }),
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  })
  t.after(() => host.close())
  const owner = new Client(host.url, host.secret)
  assert.deepEqual((await owner.item(id)).task.legacy?.folders, ['/old/path'])
  const agentId = (await owner.item(id)).task.agentId
  assert.equal((await owner.legacyGuide(agentId)).text, rules)
  assert.ok(!JSON.stringify(await owner.home()).includes(rules))
  await assert.rejects(owner.legacyGuide('default'))
  const token = 'c'.repeat(64)
  const phone = new Client(host.connectUrl!, token)
  const invitation = await owner.manage({ kind: 'invite', access: 'view' })
  assert.ok('code' in invitation)
  await phone.pair({ installation: token, code: invitation.code, label: 'mobile' })
  const pending = await phone.pairStatus()
  assert.ok(pending.state === 'pending')
  await owner.manage({ kind: 'approve', access: 'view', deviceId: pending.device.id })
  const home = await phone.home(),
    item = await phone.item(id),
    inbox = await phone.list('复盘')
  assert.equal(item.turns[0]?.reply, '来源 north')
  assert.ok(!home.methods[0]?.legacy)
  await assert.rejects(phone.legacyGuide(agentId))
  assert.ok(!JSON.stringify(home).includes(digest(rules)))
  for (const page of [home, inbox, item]) {
    const body = JSON.stringify(page)
    assert.ok(!body.includes('/old/path') && !body.includes('console:one') && !body.includes(rules))
  }
})

test('backup attachments are scoped by the manifest, linked by exact aliases and repairable after copying missing bytes', async (t) => {
  const dir = temp(t),
    from = join(dir, 'old'),
    root = join(dir, 'new')
  fixture(from, 'north')
  const b = backedChat(from, 'north')
  const config = { from, root, source: 'history', space: 'test' }
  const apply = { ...config, apply: true }
  const original = snapshot(from)
  const dry = importCopy(config)
  assert.equal(dry.attachments.inputs, 1)
  assert.equal(dry.attachments.outputs, 1)
  assert.equal(existsSync(root), false)
  assert.deepEqual(snapshot(from), original)
  const taskId = dry.mapping.find((m) => m.kind === 'task' && m.original === 'shared-id')!.id
  b.save(b.outputFile, b.result.replace('78', '79'))
  const first = importCopy(apply)
  assert.equal(first.attachments.outputs, 0)
  assert.equal(first.attachments.inputs, 1)
  const catalog = await discoverModels({ CW_OFFLINE: '1' })
  const db = new Store(root)
  try {
    const work = new Work(db, catalog)
    const item = work.item(taskId)
    assert.equal(item.resources.length, 1)
    assert.equal(item.turns[0]!.files[0], item.resources[0]!.id)
    assert.equal(item.task.legacy?.partial, true)
    assert.match(item.turns[0]!.reply, /需重新关联/)
    assert.equal(item.artifacts.length, 0)
    work.dispatch(
      localOwner,
      envelope(db.identity, {
        kind: 'task.update',
        taskId,
        title: '新版标题',
        pinned: false,
        archived: true,
      }),
    )
  } finally {
    db.close()
  }
  b.save(b.outputFile, b.result)
  const repair = importCopy(config)
  assert.equal(repair.attachments.repairedTasks, 1)
  assert.equal(repair.attachments.outputs, 1)
  assert.equal(repair.added.turns, 0)
  assert.deepEqual(importCopy(apply).mapping, repair.mapping)
  assert.equal(importCopy(apply).attachments.repairedTasks, 0)
  const reopened = new Store(root)
  try {
    const work = new Work(reopened, catalog)
    const send = (a: Action) => work.dispatch(localOwner, envelope(reopened.identity, a))
    const item = work.item(taskId)
    assert.equal(item.task.title, '新版标题')
    assert.equal(item.task.archived, true)
    assert.equal(item.task.pinned, false)
    assert.equal(item.task.legacy?.partial, false)
    assert.equal(item.turns.length, 1)
    assert.equal(item.turns[0]!.reply, '报价已整理')
    assert.equal(item.turns[0]!.text, '')
    assert.equal(item.resources[0]!.name, '报价 %25.csv')
    assert.equal(item.artifacts.length, 1)
    assert.equal(item.artifacts[0]!.kind, 'markdown')
    const edition = item.artifacts[0]!.editions[0]!
    assert.equal(edition.turnId, item.turns[0]!.id)
    assert.equal(readResource(reopened, edition.resource).toString(), b.result)
    send({ kind: 'task.update', taskId, archived: false })
    const fork = send({ kind: 'task.branch', taskId, mode: 'fork' }).taskId!
    const next = send({ kind: 'task.send', taskId: fork, text: '继续核对' }).turnId!
    const turn = reopened.require('turns', next)
    const context = String(await inputParts(work, turn))
    assert.doesNotMatch(context, /C:|file:|隐藏内容|\/old\/result/)
    assert.ok(context.includes(item.resources[0]!.id))
    assert.equal(
      readResource(reopened, resourceFor(work, turn, item.resources[0]!.id)).toString(),
      b.input,
    )
    assert.equal(
      readResource(reopened, resourceFor(work, turn, edition.resource.id)).toString(),
      b.result,
    )
    assert.equal(work.item(fork).artifacts.length, 1)
  } finally {
    reopened.close()
  }
  b.save(b.outputFile, b.result + '内容被改写')
  assert.equal(importCopy(apply).conflicts, 1)
  b.save(b.outputFile, b.result)
  b.message.response.output[1]!.content[0]!.text = '另一个回答'
  b.display()
  assert.equal(importCopy(apply).conflicts, 1)
})
test('ambiguous references, external entries and symlinks do not substitute a different upload', (t) => {
  const dir = temp(t),
    from = join(dir, 'old'),
    root = join(dir, 'new')
  fixture(from, 'north')
  const b = backedChat(from, 'north')
  const config = { from, root, source: 'history', space: 'test' }
  b.entries.push(b.pack([b.ref], b.result, b.outputFile))
  b.index()
  assert.equal(importCopy(config).attachments.inputs, 0)
  b.entries.pop()
  b.entries[0]!.workspace_path = '../' + b.inputFile
  b.index()
  assert.equal(importCopy(config).attachments.inputs, 0)
  b.entries[0] = b.pack([b.ref], b.input, 'agent.json')
  b.index()
  assert.equal(importCopy(config).attachments.inputs, 0)
  if (process.platform !== 'win32') {
    b.entries[0] = b.pack([b.ref], b.input, 'media/.backup-resources/files/alias.csv')
    symlinkSync(join(b.root, b.inputFile), join(b.root, b.entries[0]!.workspace_path))
    b.index()
    assert.equal(importCopy(config).attachments.inputs, 0)
  }
  assert.equal(existsSync(root), false)
})
