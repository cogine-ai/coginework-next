import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider, fauxAssistantMessage as answer } from '@earendil-works/pi-ai/providers/faux'
import { temp, until } from './helpers.ts'
import { fixture, write } from './fixtures/legacy.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { Connect } from '../src/host/connect.ts'
import { attach, connectRoot, readResource } from '../src/host/files/resources.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { importCopy } from '../src/host/migration/import.ts'
import { backup, doctor, restore } from '../src/host/migration/backup.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'

test('a portable restore keeps Pi context and originals, leaves external actions, jobs and devices detached', async (t) => {
  const dir = temp(t),
    root = join(dir, 'original'),
    dest = join(dir, 'portable'),
    fresh = join(dir, 'restored')
  let db = new Store(root)
  t.after(() => db.close())
  const fake = fauxProvider({ tokensPerSecond: 0 })
  const models = createModels()
  models.setProvider(fake.provider)
  const catalog = catalogFor(models, 'faux/faux-1')
  let work = new Work(db, catalog)
  let runtime = await openRuntime(work)
  t.after(() => runtime.close())
  const send = (action: Action) => work.dispatch(localOwner, envelope(db.identity, action))
  const connection = new Connect(db, 'https://example.com')
  const invitation = connection.invite('control')
  const installation = 'a'.repeat(64)
  const pending = connection.claim({ code: invitation.code, label: 'do not copy device', installation })
  connection.manage({ kind: 'approve', deviceId: pending.id, access: 'control' })
  const latest = attach(db, 'one.txt', Buffer.from('data'))
  attach(db, 'two.txt', Buffer.from('data'))
  const folder = connectRoot(db, join(process.cwd(), 'examples'))
  const oldIdentity = db.identity
  fake.setResponses([
    answer('a unique old result'),
    (input) =>
      answer(JSON.stringify(input.messages).includes('a unique old result') ? 'remembered' : 'missing'),
  ])
  const taskId = send({
    kind: 'task.start',
    text: '第一轮',
    files: [latest.id],
    roots: [folder.id],
    agentId: 'default',
  }).taskId!
  const job = send({
    kind: 'schedule.save',
    agentId: 'default',
    cron: '0 8 * * 1',
    timezone: 'UTC',
    name: '日报',
    enabled: true,
    text: 'hello',
    revision: 0,
  }).entityId!
  await until(() => work.item(taskId).task.status === 'done')
  db.write(() => {
    db.task({ ...db.require('tasks', taskId), origin: 'acp:sample' })
    const schedule = db.require('schedules', job)
    db.put(
      'schedules',
      {
        ...schedule,
        retryAt: Date.now() + 90_000,
        last: { state: 'retry', time: Date.now(), error: '503' },
      },
      schedule.agentId,
      'on',
    )
    db.put(
      'editorSessions',
      {
        id: 'sample',
        origin: 'acp:sample',
        taskId,
        cwd: '/example/old-editor-project',
        created: Date.now(),
      },
      'acp:sample',
    )
  })
  const turnId = work.item(taskId).turns[0]!.id
  db.write(() => {
    db.put(
      'incoming',
      {
        id: 'unknown',
        delivery: 'pending',
        fingerprint: 'inbound',
        taskId,
        turnId,
        chat: '1',
        message: 12,
      },
      taskId,
      'pending',
    )
    db.put(
      'effects',
      { id: 'write', name: 'mail', taskId, turnId, created: Date.now(), state: 'issued', args: '{}' },
      turnId,
      'issued',
    )
  })
  await runtime.close()
  assert.throws(() => backup(root, dest), /已有主机/)
  db.close()
  write(join(root, 'skills', 'weekly', 'SKILL.md'), '---\nname: weekly\n---\ncheck items')
  write(join(root, 'extensions.json'), { mcp: [{ token: 'not-a-secret' }] })
  write(join(root, 'endpoint.json'), { secret: 'do not copy' })
  const info = doctor(root)
  assert.equal(info.files, 1)
  assert.equal(info.schedules, 1)
  assert.equal(info.runtime, true)
  assert.throws(() => backup(root, join(root, 'portable')), /互不包含/)
  write(join(root, 'skills', 'weekly', 'references', '检查.md'), '一项一项核对')
  write(join(root, 'skills', 'weekly', 'scripts', 'backup.py'), 'excluded')
  assert.equal(backup(root, dest).manualSkills, 1)
  assert.throws(() => backup(root, dest), /已存在/)
  assert.ok(!readFileSync(join(dest, 'work.sqlite')).includes('do not copy device'))
  assert.ok(!readFileSync(join(dest, 'work.sqlite')).includes('old-editor-project'))
  assert.equal(existsSync(join(dest, 'extensions.json')), false)
  assert.throws(() => restore(dest, root), /已存在/)
  const cloned = restore(dest, fresh)
  assert.equal(cloned.pausedSchedules, 1)
  assert.equal(cloned.schedules, 0)
  assert.equal(cloned.pendingActions, 1)
  assert.equal(cloned.pendingReplies, 1)
  assert.equal(cloned.space, info.space)
  assert.ok(cloned.generation > info.generation)
  assert.equal(existsSync(join(fresh, 'skills')), false)
  assert.equal(existsSync(join(fresh, 'manual', 'skills', 'weekly', 'SKILL.md')), true)
  assert.equal(
    readFileSync(join(fresh, 'manual', 'skills', 'weekly', 'references', '检查.md'), 'utf8'),
    '一项一项核对',
  )
  assert.equal(existsSync(join(fresh, 'manual', 'skills', 'weekly', 'scripts', 'backup.py')), false)
  assert.equal(existsSync(join(fresh, 'endpoint.json')), false)
  assert.equal(doctor(fresh).files, 1)
  db = new Store(fresh)
  assert.notEqual(db.identity.hostId, oldIdentity.hostId)
  assert.equal(new Connect(db, 'https://example.com').authorize(installation), undefined)
  assert.equal(db.list('roots').length, 0)
  assert.equal(db.list('editorSessions').length, 0)
  assert.equal(db.require('tasks', taskId).origin, 'restored')
  assert.deepEqual(db.require('tasks', taskId).roots, [])
  assert.equal(db.require('incoming', 'unknown').delivery, 'unknown')
  assert.equal(db.require('effects', 'write').state, 'unknown')
  assert.equal(db.require('schedules', job).next, null)
  assert.equal(db.require('schedules', job).retryAt, undefined)
  assert.equal(db.require('schedules', job).last?.state, 'failed')
  assert.deepEqual(readResource(db, db.require('resources', latest.id)), Buffer.from('data'))
  work = new Work(db, catalog)
  runtime = await openRuntime(work)
  assert.equal(work.item(taskId).task.status, 'unconfirmed')
  assert.equal(work.item(taskId).turns[0]?.actions?.[0]?.state, 'unknown')
  const next = { kind: 'task.send', taskId, text: '第二轮' } as const
  assert.throws(() => work.dispatch(localOwner, envelope(oldIdentity, next)), /工作空间/)
  send(next)
  await until(() => !work.item(taskId).task.active)
  assert.equal(work.item(taskId).turns[1]?.status, 'done')
  assert.equal(work.item(taskId).task.status, 'unconfirmed')
  assert.deepEqual(
    work.item(taskId).turns.map((t) => t.reply),
    ['a unique old result', 'remembered'],
  )
  send({
    kind: 'effect.resolve',
    taskId,
    turnId,
    effectId: 'write',
    outcome: 'confirmed',
    evidence: '已查到邮件发送记录',
  })
  assert.equal(work.item(taskId).task.status, 'done')
  assert.equal(work.item(taskId).turns[0]?.actions?.[0]?.manual, true)
  const original = new Store(root)
  try {
    assert.equal(original.list('turns').length, 1)
    assert.equal(original.require('schedules', job).enabled, true)
    assert.equal(
      new Connect(original, 'https://example.com').authorize(installation)?.access,
      'control',
    )
  } finally {
    original.close()
  }
})

test('copy verification fails closed without a stale destination or modifying other directories', (t) => {
  const dir = temp(t),
    root = join(dir, 'root'),
    portable = join(dir, 'copy'),
    target = join(dir, 'recovered')
  const db = new Store(root)
  const r = attach(db, 'source.txt', Buffer.from('test'))
  db.close()
  backup(root, portable)
  const src = join(portable, 'blobs', r.hash.slice(0, 2), r.hash)
  writeFileSync(src, 'bad!')
  assert.throws(() => restore(portable, target), /校验失败/)
  assert.ok(!existsSync(target))
  writeFileSync(src, 'test')
  writeFileSync(join(portable, 'work.sqlite'), 'bad!')
  assert.throws(() => restore(portable, target), /校验失败/)
  assert.deepEqual(readdirSync(dir).sort(), ['copy', 'root'])
  writeFileSync(join(root, 'blobs', r.hash.slice(0, 2), r.hash), 'bad!')
  assert.throws(() => doctor(root), /校验失败/)
  assert.throws(() => backup(root, target), /校验失败/)
  assert.ok(!existsSync(target))
})
test('offline import without Pi preserves stable import receipts, open runs cannot be copied', (t) => {
  const dir = temp(t),
    root = join(dir, 'root'),
    dest = join(dir, 'backup'),
    fresh = join(dir, 'restored')
  const from = join(dir, 'from')
  fixture(from, 'north')
  const config = { root, from, source: 'A', space: 'demo', apply: true }
  importCopy(config)
  assert.equal(backup(root, dest).runtime, false)
  restore(dest, fresh)
  assert.equal(importCopy({ ...config, root: fresh }).unchanged, 7)
  const db = new Store(root)
  const work = new Work(db, catalogFor(createModels()))
  work.dispatch(
    localOwner,
    envelope(db.identity, { kind: 'task.start', agentId: 'default', text: '/提醒 核对' }),
  )
  db.close()
  assert.throws(() => backup(root, join(dir, 'another')), /停止/)
})

test('portable restoration keeps the selected skill files inert and pauses checks tied to the old installation', (t) => {
  const base = temp(t)
  const home = join(base, 'work'),
    dest = join(base, 'copy'),
    restored = join(base, 'new')
  const initial = new Store(home)
  try {
    initial.write(() => {
      initial.put(
        'followUps',
        {
          id: 'press-status',
          taskId: 'proof-task',
          turnId: 'proof-turn',
          revision: 4,
          reason: 'receipt',
          state: 'scheduled',
          server: 'print',
          tool: 'sheet',
          subject: 'read-sheet',
          target: 'X-284',
          created: 1,
          updated: 1,
          canQuery: true,
          lastEvent: 3,
          retryOnResume: true,
        },
        'proof-task',
        'scheduled',
      )
    })
  } finally {
    initial.close()
  }
  const skill = join(home, 'skills', 'timed')
  write(join(skill, 'SKILL.md'), '---\nname: timed\n---\n[规则](details.md) [计算](scripts/count.mjs)')
  write(join(skill, 'details.md'), '先查排期。')
  write(join(skill, 'scripts', 'count.mjs'), 'throw Error("never start during restore")')
  write(join(skill, 'scripts', 'shared.py'), 'minutes=18')
  backup(home, dest)
  restore(dest, restored)
  const copy = new Store(restored)
  t.after(() => copy.close())
  assert.equal(existsSync(join(restored, 'skills', 'timed')), false)
  for (const path of ['details.md', 'scripts/count.mjs', 'scripts/shared.py']) {
    assert.deepEqual(
      readFileSync(join(restored, 'manual', 'skills', 'timed', path)),
      readFileSync(join(skill, path)),
    )
  }
  const row = copy.require('followUps', 'press-status')
  assert.equal(row.state, 'paused')
  assert.equal(row.revision, 5)
  assert.equal(row.lastEvent, 3)
  assert.equal(row.retryOnResume, undefined)
  assert.equal(copy.list('followUps', "AND state='scheduled'").length, 0)
})

test('restoring keeps the history of applied originals but drops old undo and writing handles', async (t) => {
  const base = temp(t)
  const home = join(base, 'work'),
    dest = join(base, 'copy'),
    fresh = join(base, 'new')
  const first = new Store(home)
  const fake = fauxProvider({ tokensPerSecond: 0 })
  const models = createModels()
  models.setProvider(fake.provider)
  const work = new Work(first, catalogFor(models, 'faux/faux-1'))
  const runtime = await openRuntime(work)
  let turnId: string
  try {
    fake.setResponses([answer('已整理')])
    const { taskId } = work.dispatch(
      localOwner,
      envelope(first.identity, { kind: 'task.start', text: '请整理文稿', agentId: 'default' }),
    )
    await until(() => work.item(taskId!).task.status === 'done')
    turnId = work.item(taskId!).turns[0]!.id
    first.write(() =>
      first.turn({
        ...first.require('turns', turnId),
        originals: [
          {
            artifactId: 'applied',
            stage: 'applied',
            allowCopy: false,
            installed: 'move-1',
            publication: { id: 'move-1', version: 1, created: 1, state: 'saved' },
          },
          {
            artifactId: 'copy',
            stage: 'draft',
            allowCopy: false,
            publication: { id: 'move-2', version: 2, created: 2, state: 'writing' },
          },
          { artifactId: 'another', stage: 'accepted', allowCopy: true },
        ],
      }),
    )
  } finally {
    await runtime.close()
    first.close()
  }
  backup(home, dest)
  restore(dest, fresh)
  const db = new Store(fresh)
  t.after(() => db.close())
  assert.deepEqual(db.require('turns', turnId).originals, [
    { artifactId: 'applied', stage: 'applied', allowCopy: false },
    { artifactId: 'copy', stage: 'draft', allowCopy: false },
    { artifactId: 'another', stage: 'accepted', allowCopy: true },
  ])
})
