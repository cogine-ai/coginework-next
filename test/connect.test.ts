import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/host/store.ts'
import { Connect } from '../src/host/connect.ts'
import { temp } from './helpers.ts'

test('connect claim is single use, pending until approval, scoped, persistent and individually revocable', (t) => {
  const dir = temp(t)
  let db = new Store(dir)
  t.after(() => db.close())
  const address = 'https://work.example'
  let c = new Connect(db, address)
  const invitation = c.invite('view')
  const request = { code: invitation.code, label: 'phone', installation: 'a'.repeat(64) }
  const pending = c.claim(request)
  assert.equal(pending.state, 'pending')
  assert.equal(c.authorize(request.installation), undefined)
  assert.throws(() => c.claim({ ...request, installation: 'b'.repeat(64) }))
  assert.equal(c.claim(request).id, pending.id)
  assert.throws(() => c.manage({ kind: 'approve', deviceId: pending.id, access: 'control' }))
  c.manage({ kind: 'approve', deviceId: pending.id, access: 'view' })
  assert.equal(c.authorize(request.installation)?.access, 'view')
  assert.ok(!JSON.stringify(c.list()).includes(invitation.code))
  assert.ok(!JSON.stringify(c.list()).includes(request.installation))
  db.close()
  db = new Store(dir)
  c = new Connect(db, address)
  assert.equal(c.authorize(request.installation)?.access, 'view')
  c.manage({ kind: 'pause', paused: true })
  assert.equal(c.authorize(request.installation), undefined)
  c.manage({ kind: 'pause', paused: false })
  assert.equal(c.authorize(request.installation)?.access, 'view')
  c.manage({ kind: 'revoke', deviceId: pending.id })
  assert.equal(c.authorize(request.installation), undefined)
  assert.equal(c.status(request.installation).state, 'revoked')
})

test('a changed device must be reviewed again, even with an identical neighbour', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const c = new Connect(db, 'https://work.example')
  const pair = (key: string) =>
    c.claim({ code: c.invite('control').code, label: '手机', installation: key.repeat(64) })
  const a = pair('b'),
    b = pair('a')
  const first = { deviceId: a.id, expected: { label: '手机', state: 'active' } }
  assert.throws(() => c.manage({ ...first, kind: 'rename', label: '备用' }))
  for (const d of [a, b]) c.manage({ kind: 'approve', deviceId: d.id, access: 'control' })
  assert.throws(() =>
    c.manage({ kind: 'revoke', deviceId: b.id, expected: { label: '手机', state: 'pending' } }),
  )
  c.manage({ ...first, kind: 'rename', label: ' 日常手机 ' })
  assert.throws(() => c.manage({ ...first, kind: 'rename', label: '过时名称' }))
  assert.throws(() => c.manage({ ...first, kind: 'revoke' }))
  assert.equal(c.list().devices.length, 2)
  assert.deepEqual(c.authorize('b'.repeat(64))?.device, { id: a.id, label: '日常手机' })
  c.manage({ kind: 'revoke', deviceId: a.id, expected: { label: '日常手机', state: 'active' } })
  assert.equal(c.status('b'.repeat(64)).state, 'revoked')
  assert.deepEqual(c.authorize('a'.repeat(64))?.device, { id: b.id, label: '手机' })
  assert.throws(() =>
    c.manage({
      kind: 'rename',
      deviceId: a.id,
      label: '复活',
      expected: { label: '日常手机', state: 'active' },
    }),
  )
})
