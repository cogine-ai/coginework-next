import test from 'node:test'
import assert from 'node:assert/strict'
import { representation } from '../src/host/http.ts'

test('static representations respect explicit exclusions, preferences and a missing gzip file', () => {
  for (const choice of [
    undefined,
    '',
    'br',
    'gzip;q=0',
    'identity, gzip;q=0.1',
    '*;q=0,identity;q=0.2',
    'gzip; q=0, *;q=1',
    'gzip;q=2',
    'gzip;q=oops',
  ])
    assert.equal(representation(choice, true), 'identity', choice)
  for (const choice of [
    'gzip',
    'br, gzip, deflate',
    '*',
    'GZIP; q=1.0, identity;q=0.2',
    'gzip;q=0.3, identity;q=0',
    '*;q=0, gzip;q=0.5',
  ])
    assert.equal(representation(choice, true), 'gzip', choice)
  assert.equal(representation('gzip', false), 'identity')
  assert.throws(() => representation('gzip,identity;q=0', false), { status: 406 })
  assert.throws(() => representation('*;q=0', true), { status: 406 })
})
