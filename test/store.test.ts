import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/host/store.ts'
import { envelope } from '../src/protocol/commands.ts'

test('one writer, persistent address and receipt, checked scope and canonical payload', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cw-store-'))
  let db = new Store(root)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  assert.throws(() => new Store(root), /主机/)
  const at = db.identity
  const actor = { subject: 'me', access: 'owner' as const }
  const c = envelope(at, { kind: 'task.start', agentId: 'default', text: 'A' })
  let calls = 0
  const perform = () => ({ taskId: String(++calls) })
  assert.deepEqual(db.dispatch(actor, c, perform), { taskId: '1' })
  assert.equal(db.cursor, 1)
  db.close()
  db = new Store(root)
  assert.deepEqual(db.identity, at)
  assert.deepEqual(
    db.dispatch(
      actor,
      { ...c, action: { agentId: 'default', text: 'A', kind: 'task.start' } },
      perform,
    ),
    { taskId: '1' },
  )
  assert.equal(db.cursor, 1)
  assert.throws(() => db.dispatch(actor, { ...c, action: { ...c.action, text: 'B' } }, perform), /命令/)
  assert.throws(() => db.dispatch(actor, { ...c, generation: 9 }, perform), /空间/)
  assert.throws(() => db.dispatch({ ...actor, access: 'view' }, c, perform), /查看/)
  assert.equal(db.dispatch({ ...actor, subject: 'second' }, c, perform).taskId, '2')
  assert.equal(calls, 2)
})

test('a failed command publishes nothing and leaves no partial state', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cw-rollback-'))
  const db = new Store(root)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const c = envelope(db.identity, { kind: 'task.start', agentId: 'default', text: 'A' })
  let changes = 0
  db.subscribe(() => changes++)
  const actor = { subject: 'me', access: 'owner' as const }
  assert.throws(
    () =>
      db.dispatch(actor, c, () => {
        db.put('roots', { id: 'draft', name: 'draft', path: 'draft' })
        throw Error('crash')
      }),
    /crash/,
  )
  assert.equal(changes, 0)
  assert.equal(db.get('roots', 'draft'), undefined)
  db.dispatch(actor, c, () => ({}))
  assert.equal(changes, 1)
  assert.equal(db.cursor, 1)
})

test('lost replies are readable without executing; withdrawing a draft fences a late delivery across restart', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cw-withdraw-'))
  let db = new Store(root)
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const actor = { access: 'control' as const, subject: 'phone' }
  const cmd = envelope(db.identity, { kind: 'task.start', agentId: 'default', text: 'one' })
  const retry = { ...cmd, commandId: cmd.commandId + '2' }
  assert.deepEqual(db.reconcile(actor, cmd), { state: 'unknown' })
  assert.equal(db.cursor, 0)
  assert.deepEqual(db.reconcile(actor, cmd, true), { state: 'withdrawn' })
  assert.deepEqual(db.reconcile(actor, cmd, true), { state: 'withdrawn' })
  assert.equal(db.cursor, 1)
  const receipt = db.dispatch(actor, retry, () => ({ taskId: 't' }))
  db.close()
  db = new Store(root)
  assert.throws(() => db.dispatch(actor, cmd, () => assert.fail('late execution')), /草稿/)
  assert.deepEqual(db.reconcile(actor, retry, true), { state: 'accepted', receipt })
  assert.deepEqual(db.reconcile({ ...actor, subject: 'other' }, retry), { state: 'unknown' })
  assert.throws(() => db.reconcile({ ...actor, access: 'view' }, retry), /查看/)
  assert.throws(
    () => db.reconcile(actor, { ...retry, action: { ...retry.action, text: 'different' } }),
    /命令/,
  )
  assert.equal(db.cursor, 2)
})
