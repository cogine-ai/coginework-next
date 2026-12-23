import { canUse } from '../src/host/runtime/retrieval.ts'
import { unsupportedPageClaim } from '../src/host/runtime/answer.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rememberTrial, retryPage } from '../src/host/runtime/pages.ts'
import type { Turn } from '../src/protocol/views.ts'
import type { PageTrial } from '../src/protocol/page.ts'
import { PageTrials } from '../src/host/page-trials.ts'
import { pageProgress } from '../src/host/files/page-progress.ts'
import { localOwner } from '../src/host/store.ts'
import { progressUpdate, type PageRequest } from '../src/protocol/page.ts'
import { agent } from './fixtures/agent.ts'

test('a trial is addressed to a screen on the same task, drops on close and does not wait in headless mode', async () => {
  const trials = new PageTrials()
  let sent: PageRequest | undefined
  const off = trials.watch({
    taskId: 'A',
    reader: 'owner',
    send: (r) => {
      sent = r
      return true
    },
  })
  assert.equal((await trials.run('B', 'v2', undefined)).state, 'unavailable')
  assert.equal(sent, undefined)
  const res = trials.run('A', 'v2', undefined, { target: '详情', expect: '温度' })
  const ticket = sent as unknown as PageRequest
  assert.equal(ticket.fileId, 'v2')
  assert.throws(
    () => trials.complete('guest', { id: ticket.id, state: 'passed', detail: 'ok' }),
    /已结束/,
  )
  off()
  assert.equal((await res).state, 'unavailable')
  assert.throws(
    () => trials.complete('owner', { id: ticket.id, state: 'passed', detail: 'ok' }),
    /已结束/,
  )
})
test('an interactive file is available without a connected screen and retains private revisioned progress', async (t) => {
  const a = await agent(t, (_, i) =>
    !i
      ? { tool: 'write_document', args: { name: 'map.htm', body: '<h1>海图</h1>' } }
      : { text: '已保存，等待打开。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '做一个单文件网页 map.htm。',
  }).taskId!
  const result = await a.result(taskId)
  assert.equal(result.outcome?.state, 'delivered')
  const doc = a.work.item(taskId).artifacts[0]!
  assert.equal(doc.editions[0]!.trial?.state, 'unavailable')
  const page = { artifactId: doc.id, version: 1 }
  const update = progressUpdate.parse({ revision: 0, entries: [['__proto__', '第43海区']] })
  const cursor = a.db.cursor
  const saved = pageProgress(a.db, localOwner, page, update)
  assert.equal(saved.revision, 1)
  assert.deepEqual(pageProgress(a.db, localOwner, page, update), saved)
  assert.deepEqual(pageProgress(a.db, { subject: 'reader', access: 'view' }, page), {
    entries: [],
    revision: 0,
  })
  assert.throws(() => pageProgress(a.db, localOwner, page, { entries: [], revision: 0 }), /另一处/)
  assert.throws(() => pageProgress(a.db, localOwner, { ...page, version: 2 }), /未找到/)
  assert.deepEqual(pageProgress(a.db, localOwner, page), saved)
  assert.equal(a.db.cursor, cursor)
  assert.doesNotMatch(JSON.stringify(a.work.item(taskId)), /第43海区/)
  assert.ok(
    !progressUpdate.safeParse({
      revision: 0,
      entries: [
        ['a', 'b'],
        ['a', 'd'],
      ],
    }).success,
  )
  assert.ok(!progressUpdate.safeParse({ revision: 1, entries: [['b', '海'.repeat(100000)]] }).success)
  const cleared = pageProgress(a.db, localOwner, page, { entries: [], revision: 1 })
  assert.equal(cleared.revision, 2)
  assert.throws(() => pageProgress(a.db, localOwner, page, update), /另一处/)
})

test('only the named result with the requested restore clears it, while exploratory misses can be corrected', () => {
  const t = { text: '点「领一张」，显示「剩余 10 张」。关掉再打开核对。' } as Turn
  const file = { name: '票夹.html', id: 'item', version: 1 }
  const action = { target: '领一张', expect: '剩余 10 张', reopen: true }
  const simulate = (result: PageTrial) => {
    rememberTrial(t, file, result)
    return result
  }
  simulate({ state: 'failed', detail: '重开失效', observed: '剩余 11 张', action })
  simulate({ state: 'passed', detail: '已见数字', action: { ...action, expect: '10' } })
  simulate({ state: 'passed', detail: '仅点击', action: { ...action, reopen: false } })
  expectPending()
  simulate({ state: 'failed', detail: '又试一次', observed: '剩余 11 张', action })
  expectPending()
  file.version++
  const confirmed = simulate({
    state: 'passed',
    detail: '复验通过',
    action: { ...action, expect: '剩余  10 张' },
  })
  assert.equal(confirmed.pending, undefined)
  assert.equal(t.pageFailures, undefined)
  simulate({ state: 'failed', detail: '目标未找到', action: { target: '领', expect: '剩余 10 张' } })
  simulate({
    state: 'passed',
    detail: '换一个定位方式',
    action: { target: '#correct', expect: '示例' },
  })
  assert.equal(t.pageFailures, undefined)
  function expectPending() {
    assert.equal(t.pageFailures?.length, 1)
    assert.match(t.pageFailures![0]!.detail, /领一张.*剩余 10 张/)
  }
})

test('every step is part of the requested example, even if the end counter is the same', () => {
  const t = { text: '先按出票看到余票 3，紧接着按退票看到余票 4。' } as Turn
  const file = { name: '售票.html', id: 'item', version: 1 }
  const first = { target: '出票', expect: '余票 3' }
  const action = { ...first, next: [{ target: '退票', expect: '余票 4' }] }
  rememberTrial(t, file, { state: 'failed', observed: '余票 3', detail: '第二步没生效', action })
  assert.match(t.pageFailures![0]!.detail, /出票.*余票 3.*退票.*余票 4/)
  rememberTrial(t, file, { state: 'passed', detail: '单独第一步通过', action: first })
  assert.equal(t.pageFailures?.length, 1)
  rememberTrial(t, file, {
    state: 'passed',
    detail: '其他按钮',
    action: { ...first, next: [{ target: '刷新', expect: '余票 4' }] },
  })
  assert.equal(t.pageFailures?.length, 1)
  rememberTrial(t, file, { state: 'passed', detail: '两步通过', action })
  assert.equal(t.pageFailures, undefined)
})

test('a longer successful trial can prove its prefix but cannot imply a reload at that point', () => {
  const file = { name: '箱号.html', id: 'crate', version: 1 }
  for (const reopen of [true, false]) {
    const t = { text: '按入库看到存量 1，按发货看到存量 0。' } as Turn
    const action = { target: '入库', expect: '存量 1', reopen }
    rememberTrial(t, file, { state: 'failed', detail: '没生效', observed: '存量 0', action })
    rememberTrial(t, file, {
      state: 'passed',
      detail: '两步成功并重开',
      action: { ...action, reopen: true, next: [{ target: '发货', expect: '存量 0' }] },
    })
    assert.equal(!!t.pageFailures, reopen)
  }
})

test('inspection does not replace an unresolved example or clear a previous attempt', () => {
  const t = { text: '按取号，显示一号' } as Turn
  const file = { name: '取号.html', id: 'a', version: 1 }
  rememberTrial(t, file, {
    state: 'failed',
    action: { target: '取号', expect: '一号' },
    detail: '按了仍旧没号',
    observed: '没号',
  })
  rememberTrial(t, file, { state: 'observed', action: { target: '试试' }, detail: '只观察' })
  assert.equal(t.pageFailures?.length, 1)
  assert.match(t.pageFailures![0]!.detail, /按了仍旧没号/)
})
test('only repeated unconfirmed trials suppress the next probe, never a new edition, requirement or read', () => {
  const probe = (edition = 'v1', evidence = 'no change') => ({
    id: 't',
    name: 'try_page',
    summary: '',
    status: 'done' as const,
    pageProbe: { edition, evidence },
  })
  const t = { steps: [probe(), probe(), probe()] } as Turn
  assert.equal(canUse(t, 'try_page'), false)
  assert.equal(canUse(t, 'edit_document'), true)
  assert.equal(canUse(t, 'read_material'), true)
  t.revisedAfterStep = 1
  assert.equal(canUse(t, 'try_page'), true)
  t.revisedAfterStep = 0
  t.steps.push(probe('v2'))
  assert.equal(canUse(t, 'try_page'), true)
  t.steps = [0, 1, 2, 3].map((i) => probe('v3', String(i)))
  assert.equal(canUse(t, 'try_page'), true)
  t.steps.push(probe('v3', '4'))
  assert.equal(canUse(t, 'try_page'), false)
  t.steps.push({ id: 'r', name: 'read_material', status: 'done', summary: 'new information' })
  assert.equal(canUse(t, 'try_page'), true)
})

test('a check of something else does not authorize a blanket verification claim', () => {
  const missing = { pageFailures: [{ artifactId: 'a', detail: '试用中断' }] }
  assert.ok(unsupportedPageClaim(missing, '所有关键操作均已亲自验证通过。'))
  assert.ok(unsupportedPageClaim(missing, 'All tests passed.'))
  assert.ok(!unsupportedPageClaim(missing, '加一已验证通过。重开还没有测试。'))
  assert.ok(!unsupportedPageClaim(missing, '操作未验证通过。'))
  assert.ok(!unsupportedPageClaim(missing, 'The check passed. Reload was not tested.'))
  assert.ok(!unsupportedPageClaim({}, '所有操作已验证通过。'))
})

for (const overclaim of [false, true])
  test(
    'a repeated inconclusive page trial gets a chance to read, then one tool-free correction ' +
      (overclaim ? 'with a receipt fallback' : 'without repeating the action'),
    async (t) => {
      const file = '流量.html'
      const app = await agent(t, (_, i) => {
        if (!i) return { tool: 'write_document', args: { name: file, body: '<button>接收</button>' } }
        if (i <= 3 || i === 5)
          return { tool: 'try_page', args: { file, target: '接收', expect: '新消息 ' + i } }
        if (i === 4) return { tool: 'read_material', args: { source: file } }
        if (i === 6 || overclaim) return { text: '所有关键操作均已亲自验证通过。' }
        return { text: '页面已交付，接收操作还没有通过核对。' }
      })
      const id = app.send({
        kind: 'task.start',
        agentId: 'default',
        text: '做一个流量.html，点接收并核对效果。',
      }).taskId!
      const off = app.work.trials.watch({
        taskId: id,
        reader: 'test',
        send: (r) => {
          app.work.trials.complete(
            'test',
            r.action
              ? { id: r.id, state: 'failed', detail: '内容没有更新', observed: '旧消息' }
              : { id: r.id, state: 'opened', detail: '已经打开' },
          )
          return true
        },
      })
      t.after(off)
      const turn = await app.result(id)
      assert.equal(turn.status, 'done', turn.error)
      const tool = (i: number, name: string) =>
        app.calls[i]?.tools?.some((x) => x.function.name === name)
      assert.equal(tool(3, 'try_page'), true)
      assert.equal(tool(4, 'try_page'), false)
      assert.equal(tool(4, 'read_material'), true)
      assert.equal(tool(5, 'try_page'), true)
      assert.equal(app.calls.length, 8)
      assert.equal(app.calls[7]?.tools?.length ?? 0, 0)
      assert.equal(turn.answerRepair?.reason, 'pageEvidence')
      assert.doesNotMatch(turn.reply, /亲自验证通过/)
      assert.match(
        turn.reply,
        overclaim ? /工作台未能确认.*\n.*内容没有更新/ : /接收操作还没有通过核对/,
      )
      assert.equal(turn.outcome?.state, 'partial')
    },
  )

test('a legacy client cannot mark unasserted, partially exercised or unrestored requests as passed', async (t) => {
  const file = '客流.html'
  const app = await agent(t, (_, i) => {
    if (!i) return { tool: 'write_document', args: { name: file, body: '<button>入场</button>' } }
    if (i === 1) return { tool: 'try_page', args: { file, target: '入场' } }
    if (i === 2)
      return {
        tool: 'try_page',
        args: { file, target: '入场', expect: '人数 1', next: [{ target: '入场', expect: '人数 2' }] },
      }
    if (i === 3)
      return { tool: 'try_page', args: { file, target: '入场', expect: '人数 1', reopen: true } }
    return { text: '未能核对。' }
  })
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '做个客流.html 并试用。',
  }).taskId!
  t.after(
    app.work.trials.watch({
      taskId: id,
      reader: 'test',
      send: (r) => {
        app.work.trials.complete('test', {
          id: r.id,
          state: r.action ? 'passed' : 'opened',
          detail: 'old client',
        })
        return true
      },
    }),
  )
  const turn = await app.result(id)
  assert.equal(
    turn.steps.filter((s) => s.name === 'try_page' && s.summary.includes('unavailable')).length,
    3,
  )
  assert.equal(turn.outcome?.state, 'partial')
})

const delayed = { target: '补货', expect: '余量 1', reopen: true }
async function headless(t: import('node:test').TestContext) {
  const name = '清单.html'
  const app = await agent(t, (_, i) =>
    !i
      ? { tool: 'write_document', args: { name, body: '<button>补货</button>' } }
      : i === 2
        ? { tool: 'try_page', args: { file: name, ...delayed } }
        : { text: '已保存。' },
  )
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '做一个清单.html，请实际点「补货」看到「余量 1」，重开后再核对。',
  }).taskId!
  const turn = await app.result(taskId)
  assert.equal(turn.outcome?.state, 'partial')
  assert.equal(turn.pageFailures?.length, 1)
  const retry = turn.pageFailures![0]!.retry!
  assert.deepEqual(retry.action, delayed)
  await app.restart()
  return { app, taskId, ticket: { turnId: turn.id, id: retry.id } }
}
test('a delayed browser check is limited to its recording, reader, current edition and outstanding turn', async (t) => {
  const { app, taskId, ticket } = await headless(t)
  let sends = 0
  const off = app.work.trials.watch({
    taskId,
    reader: 'desk',
    send: (r) => {
      assert.deepEqual(r.action, delayed)
      sends++
      app.work.trials.complete('desk', {
        id: r.id,
        state: 'passed',
        detail: '试过',
        reopened: sends === 1 ? undefined : true,
      })
      return true
    },
  })
  t.after(off)
  const run = (reader = 'desk') => retryPage(app.work, ticket, reader, () => {})
  assert.equal((await run('other')).state, 'unavailable')
  assert.equal(sends, 0)
  // A screen that skipped the reopen cannot consume the ticket.
  assert.equal((await run()).state, 'unavailable')
  assert.equal(app.work.item(taskId).task.outcome?.state, 'partial')
  assert.equal((await run()).state, 'passed')
  await assert.rejects(run(), /已经结束/)
  await app.restart()
  const item = app.work.item(taskId)
  assert.equal(item.task.outcome?.state, 'delivered')
  assert.equal(item.turns[0]?.pageFailures, undefined)
  assert.equal(item.artifacts[0]?.editions[0]?.trial?.state, 'passed')
  assert.equal(app.calls.length, 4)
})
test('a changed page cannot receive a prior delayed receipt', async (t) => {
  const { app, taskId, ticket } = await headless(t)
  t.after(
    app.work.trials.watch({
      taskId,
      reader: 'desk',
      send: (r) => {
        const file = app.work.item(taskId).artifacts[0]!
        file.version++
        file.editions.push({ ...file.editions[0]!, version: file.version, trial: undefined })
        app.db.write(() => app.db.put('artifacts', file, taskId))
        app.work.trials.complete('desk', { id: r.id, state: 'passed', detail: '试过', reopened: true })
        return true
      },
    }),
  )
  await assert.rejects(
    retryPage(app.work, ticket, 'desk', () => {}),
    /换版/,
  )
  assert.equal(app.work.item(taskId).task.outcome?.state, 'partial')
  assert.equal(app.work.item(taskId).artifacts[0]?.editions.at(-1)?.trial, undefined)
})
