import test from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { readPublicItem, type PublicReader } from '../src/host/github-source.ts'
import { parseIssue, coverageText } from '../src/protocol/references.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { readResource } from '../src/host/files/resources.ts'
import { references } from '../src/host/references.ts'
import { issue, thread, sampleItem } from './fixtures/public-item.ts'
import { temp } from './helpers.ts'

test('a public thread pins its origin, ordinary comments stay separate from inline reviews and empty is distinct from unavailable', async () => {
  const source = parseIssue('https://GitHub.com/Example/Inbox/pull/71#issuecomment-123')!
  assert.equal(source.url, 'https://github.com/example/inbox/pull/71')
  for (const input of [
    '#71',
    'http://github.com/a/b/issues/10',
    'https://github.com@evil.test/a/b/issues/10',
    issue + '/extra',
    'https://github.com/a/../issues/5',
    'https://github.com/a/b/issues/0',
  ])
    assert.equal(parseIssue(input), undefined)
  const fetchItem = async (mode: 'empty' | 'error' | 'more' | 'wrong') => {
    const urls: string[] = []
    const result = await readPublicItem(
      async (url, init) => {
        urls.push(url)
        assert.equal(init.redirect, 'error')
        assert.equal(init.credentials, 'omit')
        assert.ok(!new Headers(init.headers).has('Authorization'))
        if (url === thread)
          return Response.json({
            html_url: source.url,
            number: 71,
            id: 7123,
            title: '需要核对',
            body: null,
            pull_request: { merged_at: '2026-04-05' },
            comments: mode === 'empty' ? 0 : 1,
          })
        if (mode === 'empty') return Response.json([])
        if (mode === 'error' || url.endsWith('page=2')) return new Response(null, { status: 403 })
        return Response.json(
          [{ id: 12, body: '原始讨论', issue_url: mode === 'wrong' ? thread + '2' : thread }],
          { headers: { link: '<https://example.invalid/not-a-page>; rel="next"' } },
        )
      },
      source,
      new AbortController().signal,
    )
    assert.ok(urls.every((url) => url.startsWith(thread)))
    assert.equal(result.state, 'merged')
    assert.match(coverageText(result), /未查行内评审/)
    return result
  }
  assert.equal((await fetchItem('empty')).discussion, 'empty')
  assert.equal((await fetchItem('error')).discussion, 'unavailable')
  assert.equal((await fetchItem('wrong')).comments, 0)
  const part = await fetchItem('more')
  assert.equal(part.discussion, 'incomplete')
  assert.match(part.text, /原始讨论/)
  await assert.rejects(readPublicItem(sampleItem(), source, new AbortController().signal), /不符/)
})

test('a repeated read creates a single association, unlink beats a late refresh, changed identity cannot replace old bytes', async (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const gate = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  let calls = 0
  const input = sampleItem()
  const reader: PublicReader = async (url, init) => {
    if (url === thread) {
      if (++calls === 2) {
        started.resolve()
        await gate.promise
      }
      if (calls === 3)
        return Response.json({
          id: 99,
          html_url: issue,
          number: 71,
          title: '不同实体',
          body: '不应覆盖',
        })
    }
    return input(url, init)
  }
  const work = new Work(db, catalogFor(createModels()), reader)
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const first = envelope(db.identity, { kind: 'source.read', url: issue, revision: 0 })
  await assert.rejects(
    work.execute({ subject: 'phone', access: 'control' }, first, () => {}),
    /主机/,
  )
  const receipts = await Promise.all(
    Array.from({ length: 12 }, () => work.execute(localOwner, first, () => {})),
  )
  assert.equal(calls, 1)
  assert.equal(new Set(receipts.map((r) => r.entityId)).size, 1)
  const snapshot = db.require('snapshots', receipts[0]!.entityId!)
  const { taskId: task } = send({
    kind: 'task.start',
    agentId: 'default',
    files: [snapshot.id],
    text: '/阅读',
  })
  const taskId = task!,
    row = references(db, taskId)[0]!
  assert.equal(row.latest.id, snapshot.id)
  const update = envelope(db.identity, {
    kind: 'source.read',
    url: issue,
    taskId,
    revision: row.revision,
  })
  const inflight = work.execute(localOwner, update, () => {})
  await started.promise
  send({ kind: 'source.detach', taskId, id: row.id, revision: 1 })
  gate.resolve()
  await assert.rejects(inflight, /关联已更新/)
  assert.equal(references(db, taskId)[0]?.active, false)
  assert.equal(db.list('snapshots').length, 1)
  const rebound = envelope(db.identity, { kind: 'source.read', url: issue, taskId, revision: 2 })
  await assert.rejects(
    work.execute(localOwner, rebound, () => {}),
    /标识已变化/,
  )
  assert.equal(references(db, taskId)[0]?.revision, 2)
  assert.equal(db.list('snapshots').length, 1)
  const next = await work.execute(localOwner, rebound, () => {})
  assert.equal(next.revision, 3)
  assert.deepEqual(await work.execute(localOwner, rebound, () => {}), next)
  const [now] = references(db, taskId)
  assert.equal(now?.history[0]?.id, snapshot.id)
  assert.equal(now?.latest.state, 'closed')
  assert.match(readResource(db, snapshot.resource).toString(), /2350/)
  assert.match(readResource(db, now!.latest.resource).toString(), /3250/)
  assert.equal(calls, 4)
})
