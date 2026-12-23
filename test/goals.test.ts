import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { temp } from './helpers.ts'

function space(t: TestContext) {
  const dir = temp(t)
  let db = new Store(dir)
  t.after(() => db.close())
  const models = createModels()
  models.setProvider(fauxProvider({}).provider)
  const catalog = catalogFor(models, 'faux/faux-1')
  let work = new Work(db, catalog)
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const first = send({ kind: 'task.start', agentId: 'default', text: 'ready' })
  const taskId = first.taskId!
  work.finish(first.turnId!, { reply: 'ok', status: 'done' })
  function start(limit = 4, automatic = true) {
    return send({ kind: 'goal.set', taskId, text: '交付报告', target: '有原件', limit, automatic })
  }
  const item = () => work.item(taskId)
  const goal = () => item().task.goal!
  const target = () => ({ taskId, goalId: goal().id, revision: goal().revision })
  function report(
    evidence = '审阅了材料',
    next = '检查表头',
    usage?: import('../src/protocol/views.ts').Usage,
  ) {
    const turnId = item().task.active!
    assert.ok(turnId)
    work.progress({ turnId, taskId, attempt: 1 }, (turn) => {
      turn.goal!.progress = { result: 'more', evidence, next }
    })
    work.finish(turnId, { reply: '进行中', status: 'done', usage })
  }
  function reopen() {
    db.close()
    db = new Store(dir)
    work = new Work(db, catalog)
  }
  return { item, target, goal, start, send, report, reopen, taskId, work, db }
}
test('20 concurrent continue intents at the same revision admit exactly one job; one lost receipt can be recovered', async (t) => {
  const s = space(t)
  s.start(2, false)
  const a = { kind: 'goal.continue', ...s.target(), automatic: true } as const
  const cmds = Array.from({ length: 20 }, () => envelope(s.db.identity, a))
  const writes = await Promise.allSettled(cmds.map(async (c) => s.work.dispatch(localOwner, c)))
  assert.equal(writes.filter((r) => r.status === 'fulfilled').length, 1)
  const existing = s.item().task.active
  assert.ok(existing)
  assert.equal(s.work.dispatch(localOwner, cmds[0]).turnId, existing)
  s.report()
  assert.equal(s.goal().attempts, 2)
  assert.notEqual(s.item().task.active, existing)
  s.report('表头确认完成', '复算')
  assert.equal(s.goal().state, 'review')
  assert.match(s.goal().reason!, /上限/)
  assert.throws(() => s.send({ kind: 'goal.continue', ...s.target() }), /上限/)
  const next = s.send({ kind: 'goal.continue', ...s.target(), more: 1 })
  assert.ok(next.turnId)
  assert.equal(s.goal().limit, 3)
  assert.equal(s.goal().attempts, 3)
})
test('restart, no new progress, unresolved effects and user queue each prevent automatic goal continuation', (t) => {
  for (const kind of ['reopen', 'repeat', 'effect', 'next'] as const) {
    const s = space(t)
    const launched = s.start()
    if (kind === 'reopen') s.reopen()
    if (kind === 'repeat') s.report()
    if (kind === 'effect')
      s.db.write(() =>
        s.db.put(
          'effects',
          {
            id: 'pending',
            name: 'send',
            created: Date.now(),
            taskId: s.taskId,
            turnId: launched.turnId!,
            state: 'unknown',
            args: '{}',
          },
          launched.turnId,
          'unknown',
        ),
      )
    if (kind === 'next') s.send({ kind: 'task.send', taskId: s.taskId, text: '改做别的' })
    s.report()
    assert.equal(s.goal().state, 'review', kind)
    assert.equal(s.goal().attempts, kind === 'repeat' ? 2 : 1)
    assert.match(
      s.goal().reason!,
      { reopen: /恢复/, repeat: /新的进展/, effect: /核对/, next: /排队/ }[kind],
    )
    if (kind === 'next') assert.ok(!s.item().turns.at(-1)!.goal)
    else assert.equal(s.item().task.active, undefined)
  }
})
test('stale stop cannot interrupt a later attempt; stopping the current goal leaves the queue paused', (t) => {
  const s = space(t)
  s.start()
  const stale = { kind: 'goal.close', ...s.target(), verdict: 'stop', evidence: '' } as const
  s.report()
  assert.throws(() => s.send(stale), /新进展/)
  assert.equal(s.item().turns.at(-1)?.status, 'running')
  const id = s.item().task.active!
  s.send({ kind: 'task.send', taskId: s.taskId, text: '普通后续' })
  s.send({ ...stale, ...s.target() })
  assert.equal(s.item().turns.find((t) => t.id === id)?.status, 'stopping')
  s.work.finish(id, { reply: 'late', status: 'done' })
  assert.equal(s.item().task.active, undefined)
  assert.equal(s.item().task.paused, true)
  assert.equal(s.goal().state, 'stopped')
})

test('usage review counts cached tokens once, stops after a completed step and resets only on explicit continuation', (t) => {
  const s = space(t)
  s.send({
    kind: 'goal.set',
    taskId: s.taskId,
    text: '交付报告',
    target: '有原件',
    limit: 6,
    automatic: true,
    reviewTokens: 100,
  })
  const usage = { input: 20, output: 20, cacheRead: 10, cacheWrite: 5, reasoning: 10 }
  s.report('第一次', 'a', usage)
  assert.equal(s.goal().usedTokens, 55)
  assert.equal(s.goal().attempts, 2)
  s.report('第二次', 'b', usage)
  assert.match(s.goal().reason!, /用量复核点/)
  assert.equal(s.goal().usedTokens, 110)
  assert.equal(s.item().task.active, undefined)
  s.reopen()
  s.send({ kind: 'goal.continue', ...s.target(), automatic: true })
  s.report('第三次', 'c', usage)
  assert.equal(s.goal().attempts, 4)
  assert.equal(s.goal().lastReview, 110)
  s.report('第四次', 'd', { input: 5, output: 3, partial: true })
  assert.equal(s.goal().incomplete, 1)
  assert.equal(s.goal().usedTokens, 173)
  assert.match(s.goal().reason!, /报告不完整/)
  assert.equal(s.item().task.active, undefined)
  s.send({ kind: 'goal.continue', ...s.target(), automatic: true })
  s.report('第五次', 'e')
  assert.equal(s.goal().incomplete, 2)
  assert.equal(s.goal().usedTokens, 173)
  assert.match(s.goal().reason!, /报告不完整/)
})
