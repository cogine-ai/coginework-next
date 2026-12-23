import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { Work } from '../src/host/work.ts'
import { Store, digest, localOwner } from '../src/host/store.ts'
import { envelope } from '../src/protocol/commands.ts'
import { catalogFor } from '../src/host/runtime/models.ts'

const plan = {
  kind: 'schedule.save',
  agentId: 'default',
  name: '夜间航站更新',
  text: '读取 bay.tsv 的最新靠位通知，报告变化',
  timezone: 'UTC',
  enabled: true,
  revision: 0,
} as const
function monitor(t: TestContext, db: Store, work: Work) {
  const dir = temp(t),
    file = join(dir, 'bay.tsv')
  const write = (bay: string) => {
    const data = 'aircraft\tbay\nQN9\t' + bay + '\n'
    writeFileSync(file, data)
    return digest(Buffer.from(data))
  }
  const baseline = write('K')
  const source = { rootId: connectRoot(db, dir).id, path: 'bay.tsv', whenChanged: true }
  const id = work.dispatch(
    localOwner,
    envelope(db.identity, { ...plan, source, cron: '0 * * * *' }),
  ).entityId!
  const row = () => db.require('schedules', id)
  const next = () => work.tick(row().retryAt ?? row().next!)
  const finish = (error?: string) =>
    work.finish(
      row().last!.turnId!,
      error ? { status: 'failed', reply: '', error } : { status: 'done', reply: '靠位已复核' },
    )
  return { id, write, baseline, row, next, file, finish }
}

test('two real HTTP 503s leave one delayed occurrence which survives runtime restart and reads the snapshot', async (t) => {
  const a = await agent(t, (_, i) =>
    i < 2
      ? { status: 503, error: 'Service unavailable' }
      : i === 2
        ? { tool: 'read_material', args: { source: 'bay.tsv' } }
        : { text: 'QN9 改为停靠 Z。' },
  )
  const m = monitor(t, a.db, a.work),
    hash = m.write('Z')
  m.next()
  const fail = await a.result(m.row().last!.taskId!)
  assert.equal(fail.status, 'failed')
  assert.equal(a.calls.length, 2)
  assert.equal(m.row().lastHash, m.baseline)
  assert.equal(m.row().observedHash, hash)
  const deadline = m.row().retryAt!,
    first = m.row().last!
  assert.ok(deadline, JSON.stringify(m.row()))
  await a.restart()
  assert.equal(a.work.tick(deadline - 1), 0)
  assert.equal(m.next(), 1)
  assert.equal(m.row().last!.occurrence, first.occurrence)
  assert.notEqual(m.row().last!.taskId, first.taskId)
  const next = await a.result(m.row().last!.taskId!)
  assert.match(next.steps[0]!.summary, /Z/)
  assert.equal(m.row().lastHash, hash)
  assert.equal(m.row().success?.hash, hash)
  assert.equal(m.row().retryAt, undefined)
  m.next()
  m.next()
  assert.equal(a.db.list('tasks').length, 2)
})

function setup(t: TestContext) {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  return { db, work, ...monitor(t, db, work) }
}
test('newer bytes replace a failed version, disappearance is reversible and concurrent ticks do not overlap', (t) => {
  const m = setup(t),
    one = m.write('P')
  m.next()
  const second = m.write('R')
  m.next()
  assert.equal(m.row().observedHash, second)
  assert.equal(m.row().last?.hash, one)
  assert.equal(m.db.list('tasks').length, 1)
  m.finish('503')
  const old = m.row().last?.occurrence
  rmSync(m.file)
  m.next()
  assert.ok(m.row().sourceWait)
  assert.equal(m.row().enabled, false)
  m.write('R')
  m.next()
  assert.equal(m.row().sourceWait, undefined)
  assert.notEqual(m.row().last?.occurrence, old)
  assert.equal(m.row().last?.retried, false)
  const turn = m.db.require('turns', m.row().last!.turnId!)
  assert.equal(digest(readResource(m.db, m.db.require('resources', turn.files[0]!))), second)
  m.finish()
  m.next()
  assert.equal(m.row().success?.hash, second)
  assert.equal(m.db.list('tasks').length, 2)
})
for (const status of ['503', 'done'])
  test('an old receipt cannot settle a replacement schedule · ' + status, (t) => {
    const m = setup(t)
    m.write('U')
    m.next()
    const before = m.row()
    const alt = join(temp(t), 'target.tsv')
    writeFileSync(alt, 'aircraft\tbay\nQN9\tV\n')
    const source = {
      ...before.source!,
      rootId: connectRoot(m.db, join(alt, '..')).id,
      path: 'target.tsv',
    }
    m.work.dispatch(
      localOwner,
      envelope(m.db.identity, {
        ...plan,
        revision: before.revision,
        scheduleId: m.id,
        cron: before.cron,
        source,
      }),
    )
    const cursor = m.row().lastHash
    m.finish(status === 'done' ? undefined : status)
    assert.equal(m.row().lastHash, cursor)
    assert.equal(m.row().success, undefined)
    assert.equal(m.row().retryAt, undefined)
    writeFileSync(alt, 'aircraft\tbay\nQN9\tU\n')
    m.next()
    assert.notEqual(m.row().last!.turnId, before.last!.turnId)
    assert.equal(
      m.db.require('resources', m.db.require('turns', m.row().last!.turnId!).files[0]!).path,
      'target.tsv',
    )
  })

test('a replacement one-shot remains due if the previous job was still running', (t) => {
  const m = setup(t)
  m.write('F')
  m.next()
  const previous = m.row().last!.turnId
  m.work.dispatch(
    localOwner,
    envelope(m.db.identity, {
      ...plan,
      scheduleId: m.id,
      revision: m.row().revision,
      runAt: Date.now() + 60_000,
    }),
  )
  m.next()
  assert.equal(m.row().completed, undefined)
  assert.equal(m.row().last?.turnId, previous)
  m.finish('503')
  assert.equal(m.row().retryAt, undefined)
  m.next()
  assert.notEqual(m.row().last?.turnId, previous)
  assert.equal(m.row().completed, true)
})

test('a transient failure gets only one extra admission, including one-time work', (t) => {
  const m = setup(t)
  m.write('D')
  m.next()
  m.finish('429')
  m.next()
  m.finish('503')
  assert.equal(m.row().last?.state, 'failed')
  assert.equal(m.row().retryAt, undefined)
  m.next()
  m.next()
  assert.equal(m.db.list('tasks').length, 2)
  const runAt = Date.now() + 1000
  const id = m.work.dispatch(localOwner, envelope(m.db.identity, { ...plan, runAt })).entityId!
  const one = () => m.db.require('schedules', id)
  m.work.tick(runAt)
  m.work.finish(one().last!.turnId!, { status: 'failed', reply: '', error: 'HTTP 503' })
  assert.ok(one().retryAt)
  m.work.tick(one().retryAt!)
  m.work.finish(one().last!.turnId!, { status: 'done', reply: '已复核' })
  assert.equal(one().completed, true)
  assert.equal(one().next, null)
  assert.equal(one().retryAt, undefined)
  assert.equal(one().last!.retried, true)
  assert.equal(m.db.list('tasks').length, 4)
})

for (const mode of [
  'unknown',
  'issued',
  'permanent',
  'write',
  'manual retry',
  'partial text',
  'stopped',
]) {
  test('no automatic replay after ' + mode, (t) => {
    const m = setup(t)
    m.write('M')
    m.next()
    const { taskId, turnId } = m.row().last!
    if (mode === 'unknown' || mode === 'issued') {
      m.db.write(() =>
        m.db.put(
          'effects',
          {
            id: 'dispatch',
            taskId,
            turnId: turnId!,
            name: 'connector',
            state: mode,
            args: '{}',
            created: Date.now(),
          },
          turnId,
          mode,
        ),
      )
    }
    m.work.finish(turnId!, {
      status: mode === 'stopped' ? 'stopped' : 'failed',
      error: mode === 'permanent' ? 'invalid model' : '503',
      reply: mode === 'partial text' ? '已确认' : '',
      steps:
        mode === 'write' ? [{ name: 'write_document', summary: '', status: 'done', id: 'step' }] : [],
    })
    if (mode === 'manual retry') {
      assert.ok(m.row().retryAt)
      m.work.dispatch(
        localOwner,
        envelope(m.db.identity, { kind: 'run.retry', taskId: taskId!, turnId: turnId! }),
      )
    }
    assert.equal(m.row().retryAt, undefined)
    m.next()
    if (mode === 'unknown' || mode === 'issued') {
      m.write('Z')
      m.next()
      assert.throws(
        () =>
          m.work.dispatch(
            localOwner,
            envelope(m.db.identity, { kind: 'schedule.run', scheduleId: m.id }),
          ),
        /回执/,
      )
    }
    assert.equal(m.db.list('tasks').length, 1)
    assert.equal(m.row().lastHash, m.baseline)
  })
}
