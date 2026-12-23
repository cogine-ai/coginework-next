import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { ServerResponse } from 'node:http'
import { Store } from '../src/host/store.ts'
import { Updates } from '../src/host/stream.ts'
import { encodeLive, decodeLive, type Live, type WireEvent } from '../src/protocol/live.ts'
import { temp, until } from './helpers.ts'

const frame = (text: string, taskId = 'one', attempt = 1): Live => ({
  type: 'live',
  taskId,
  attempt,
  text,
  turnId: taskId + '-turn',
})
function client() {
  const bodies: string[] = []
  const response = Object.assign(new EventEmitter(), {
    writeHead() {},
    flushHeaders() {},
    end() {},
    write(text: string) {
      bodies.push(text)
      return true
    },
  }) as unknown as ServerResponse
  return {
    response,
    events: () => bodies.map((text): WireEvent => JSON.parse(text.split('data: ')[1]!)),
  }
}
test('a discontinuity, retry or replacement never appends a delta to the wrong answer', () => {
  const first = frame('中文😄')
  const next = encodeLive(first, frame('中文😄 一'))
  assert.equal(next.type, 'append')
  assert.equal(next.text, ' 一')
  assert.equal(decodeLive(first, next)?.text, '中文😄 一')
  for (const wrong of [
    undefined,
    frame(''),
    frame(first.text, 'two'),
    frame(first.text, 'one', 2),
    { ...first, turnId: 'unknown' },
    { ...first, revision: 2 },
  ]) {
    assert.equal(decodeLive(wrong, next), undefined)
  }
  for (const changed of [frame('重写'), frame('中文😄 二', 'one', 2), frame('中文😄 二', 'two')]) {
    assert.equal(encodeLive(first, changed).type, 'live')
  }
})
test('a revised generation and a saving notice replace equal text even when coalesced', (t) => {
  const db = new Store(temp(t))
  const feed = new Updates(db)
  t.after(() => {
    feed.close()
    db.close()
  })
  const a = client()
  const prior = frame('进度')
  const current = { ...prior, revision: 2 }
  feed.listen(a.response, () => true, [prior], 0, 'one')
  db.publish(current)
  const saving = { ...current, saving: true as const }
  db.publish(saving)
  assert.deepEqual(
    a.events().filter((e) => e.type === 'live'),
    [prior, current, saving],
  )
  const more = { ...current, text: current.text + ' 50%' }
  const addition = encodeLive(current, more)
  assert.equal(addition.type, 'append')
  assert.equal(decodeLive(prior, addition), undefined)
  assert.deepEqual(decodeLive(current, addition), more)
})
test('watch a single task, coalesce text, snapshot on reconnect and stop pending bytes on revocation', async (t) => {
  const db = new Store(temp(t))
  const feed = new Updates(db)
  t.after(() => {
    feed.close()
    db.close()
  })
  let allowed = true
  const first = frame('A')
  const a = client(),
    b = client(),
    blank = client()
  for (const [c, task] of [
    [a, 'one'],
    [b, 'two'],
    [blank, ''],
  ] as const) {
    feed.listen(c.response, () => allowed, [first, frame('other', 'two')], 0, task)
  }
  for (let i = 1; i <= 1000; i++) db.publish(frame('A' + '字'.repeat(i)))
  await until(
    () => a.events().some((e) => e.type === 'append' && e.text.length === 1000),
    'coalesced addition',
    700,
  )
  assert.deepEqual(
    a.events().map((e) => e.type),
    ['reset', 'live', 'append'],
  )
  assert.deepEqual(b.events(), [{ type: 'reset', cursor: 0 }, frame('other', 'two')])
  assert.deepEqual(blank.events(), [{ type: 'reset', cursor: 0 }])
  const next = client()
  feed.listen(next.response, () => allowed, [frame('替换')], 0, 'one')
  assert.deepEqual(next.events().at(-1), frame('替换'))
  db.publish(frame('替换中'))
  allowed = false
  await until(() => next.events().at(-1)?.type === 'revoked', 'revoked', 700)
  assert.deepEqual(
    next.events().map((e) => e.type),
    ['reset', 'live', 'revoked'],
  )
})

test('waiting phases cross an empty stream and preserve elapsed time on a phone with a slow clock', async (t) => {
  const db = new Store(temp(t))
  const feed = new Updates(db)
  t.after(() => {
    feed.close()
    db.close()
  })
  const { events, response } = client()
  const first: Live = {
    ...frame(''),
    modelWait: { phase: 'retry', since: 18000, until: 21200, attempt: 1 },
  }
  feed.listen(response, () => true, [first], 0, 'one')
  const sent = events()[1]
  assert.ok(sent?.type === 'live' && 'sampledAt' in sent && sent.sampledAt)
  const phone = decodeLive(undefined, { ...sent, sampledAt: 20000 }, 6000)
  assert.deepEqual(phone?.modelWait, { phase: 'retry', since: 4000, until: 7200, attempt: 1 })
  assert.equal(sent.modelWait?.since, 18000)
  const next: Live = { ...frame(''), modelWait: { phase: 'answer', since: 21200, attempt: 2 } }
  db.publish(next)
  await until(() => events().length === 3, 'change phase with no visible text')
  db.publish(frame('答'))
  const visible = events()[3]
  assert.ok(visible?.type === 'live')
  assert.equal(visible.modelWait, undefined)
  assert.equal(visible.text, '答')
})
