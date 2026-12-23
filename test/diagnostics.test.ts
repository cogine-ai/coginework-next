import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { diagnostics, observe } from '../src/host/diagnostics.ts'
import { makeText } from '../src/host/files/actions.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { temp } from './helpers.ts'

test('queue timing and confirmed editions are scoped to attempts; lost acknowledgements and branches never replay diagnostics', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const r = send({ kind: 'task.start', agentId: 'default', text: 'first' })
  const taskId = r.taskId!
  const cmd = envelope(db.identity, {
    kind: 'task.send',
    taskId,
    text: 'MY_PRIVATE_NOTE',
    required: 'document',
  })
  const turnId = work.dispatch(localOwner, cmd).turnId!
  const prior = diagnostics(db, taskId, turnId)
  assert.equal(prior.status, 'queued')
  assert.equal(prior.started, undefined)
  assert.ok(prior.queueMs !== undefined)
  const mark = db.cursor
  assert.equal(work.dispatch(localOwner, cmd).turnId, turnId)
  assert.equal(db.cursor, mark)
  work.finish(r.turnId!, { status: 'done', reply: 'OK' })
  const job = { taskId, turnId, attempt: 1 }
  const before = db.cursor
  observe(db, job, { kind: 'joined', resumed: false })
  for (let i = 0; i < 128; i++) observe(db, job, { kind: 'text', via: 'stream' })
  assert.equal(db.cursor, before)
  work.step(job, {
    id: 'MY_PRIVATE_ID',
    name: 'MY_PRIVATE_SERVER',
    summary: 'MY_PRIVATE_INPUT',
    status: 'running',
  })
  work.finish(turnId, { status: 'failed', error: 'MY_PRIVATE_ERROR', reply: '' }, 1)
  const failed = diagnostics(db, taskId, turnId)
  assert.equal(failed.events.filter((e) => e.kind === 'text').length, 1)
  assert.ok(failed.firstTextMs !== undefined)
  assert.ok(failed.queueMs !== undefined)
  send({ kind: 'run.retry', taskId, turnId, attempt: 1 })
  makeText(work, { ...job, attempt: 2 }, 'MY_PRIVATE_NAME.md', 'MY_PRIVATE_CONTENT')
  work.finish(turnId, { status: 'done', reply: 'MY_PRIVATE_REPLY' }, 2)
  const all = diagnostics(db, taskId, turnId)
  assert.equal(all.attempt, 2)
  assert.equal(all.firstTextMs, undefined)
  assert.equal(all.queueMs, undefined)
  assert.equal(all.events.filter((e) => e.kind === 'command').length, 2)
  assert.ok(all.events.some((e) => e.kind === 'end' && e.attempt === 1 && e.state === 'failed'))
  assert.ok(all.events.some((e) => e.kind === 'end' && e.attempt === 2 && e.verified))
  assert.ok(all.events.some((e) => e.kind === 'output' && e.attempt === 2 && e.version === 1))
  assert.doesNotMatch(JSON.stringify(all), /MY_PRIVATE|Bearer|\\.md|attemptKey/)
  const fork = send({ kind: 'task.branch', taskId, mode: 'fork' }).taskId!
  const copy = work.item(fork).turns.at(-1)!
  assert.equal(diagnostics(db, fork, copy.id).source, 'history')
  assert.equal(diagnostics(db, fork, copy.id).events.length, 0)
  assert.throws(() => diagnostics(db, taskId, copy.id), /不属于/)
})
