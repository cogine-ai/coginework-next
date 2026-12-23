import { proposedWatch, reminderBody } from '../src/host/runtime/watch-proposal.ts'
import { agent } from './fixtures/agent.ts'
import { capture } from '../src/host/files/resources.ts'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { hitLabel, type Watch } from '../src/protocol/watch.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { previewWatch } from '../src/host/observations.ts'
import { Work } from '../src/host/work.ts'
import { localOwner, Store, digest } from '../src/host/store.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { temp, until } from './helpers.ts'
const watch: Watch = {
  key: '卷号',
  where: [
    { column: '状态', op: 'eq', value: '可洗印' },
    { column: '余量', op: 'gte', value: '2' },
  ],
}
const csv = '卷号,状态,余量,组别,备注\n'
const ready = '007,可洗印,3,乙,已到\n',
  out = '010,可洗印,1,甲,未够\n',
  incoming = '010,可洗印,5,甲,"外景,夜"\n'
const setup = (t: TestContext, rule: Watch = watch, start = csv + ready + out, name = 'film.csv') => {
  const root = temp(t),
    dir = temp(t),
    file = join(dir, name)
  let db = new Store(root)
  const make = () => new Work(db, catalogFor(createModels()))
  let work = make()
  t.after(() => db.close())
  const write = (data: string) => writeFileSync(file, data)
  write(start)
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const action = {
    kind: 'schedule.save',
    agentId: 'default',
    revision: 0,
    name: '洗印',
    enabled: true,
    timezone: 'UTC',
    cron: '* * * * *',
    source: { whenChanged: true, watch: rule, path: name, rootId: connectRoot(db, dir).id },
    text: '/提醒 洗印员请接单',
  } as const
  const id = send(action).entityId!
  const row = () => db.require('schedules', id)
  const tick = (data?: string) => {
    if (data !== undefined) write(data)
    const before = db.list('tasks').length
    assert.equal(work.tick(row().retryAt ?? row().next!), 1)
    return db.list('tasks').length > before
  }
  const turn = () => db.require('turns', row().last!.turnId!)
  const snapshot = () => readResource(db, db.require('resources', turn().files[0]!)).toString()
  const finish = (error?: string) =>
    work.finish(
      turn().id,
      error ? { status: 'failed', reply: '', error } : { status: 'done', reply: '已核对' },
    )
  const restart = () => {
    db.close()
    db = new Store(root)
    work = make()
  }
  return {
    restart,
    file,
    id,
    action,
    send,
    row,
    turn,
    finish,
    write,
    tick,
    snapshot,
    get db() {
      return db
    },
    get work() {
      return work
    },
  }
}
test('eligibility is keyed, unrelated edits, reordered rows and unchanged matches are silent; snapshots include only new subjects', async (t) => {
  const s = setup(t)
  const oracle = [
    csv + ready + out,
    csv + out + ready,
    csv + ready.replace('3', '5') + out,
    csv + incoming + ready,
    csv + ready + incoming.replace('5', '9'),
    csv + out + ready,
    csv + incoming + ready,
    csv + incoming + ready.replace('乙', '丙'),
  ]
  const trace: boolean[] = []
  for (const [i, frame] of oracle.entries()) {
    if (i === 4) s.restart()
    const previous = s.row().success
    trace.push(s.tick(frame))
    if (!trace.at(-1)) continue
    assert.deepEqual(s.turn().schedule?.hit?.keys, ['010'])
    assert.equal(s.snapshot(), csv + incoming)
    assert.deepEqual(s.row().success, previous)
    s.finish()
    assert.equal(s.row().lastHash, digest(frame))
  }
  assert.deepEqual(trace, [false, false, false, true, false, false, true, false])
  const runtime = await openRuntime(s.work)
  try {
    assert.equal(s.tick(csv + incoming + ready + '11,可洗印,7,丙,惊蛰\n'), true)
    await until(() => !s.work.item(s.row().last!.taskId!).task.active, 'local reminder')
    assert.match(s.turn().reply, /1 条 · 11/)
    assert.equal(s.row().last?.state, 'done')
  } finally {
    await runtime.close()
  }
})
test('on an invalid frame or a missing source, retain the prior view; leave events are not inferred', (t) => {
  const s = setup(t, { ...watch, event: 'leave' })
  for (const frame of [
    csv + ready + ready,
    csv.replace('余量', '数量') + ready,
    csv + ready.replace('3', '三'),
  ]) {
    assert.equal(s.tick(frame), false)
    assert.ok(s.row().sourceWait)
  }
  rmSync(s.file)
  assert.equal(s.tick(), false)
  assert.ok(s.row().sourceWait)
  assert.equal(s.tick(csv + ready + out), false)
  assert.equal(s.row().sourceWait, undefined)
  assert.equal(s.tick(csv + out), true)
  assert.equal(s.snapshot(), '卷号\n007\n')
  assert.match(hitLabel(s.turn().schedule!.hit!), /007（已离开）/)
  s.finish()
  assert.equal(s.tick(csv + out + ready), false)
  assert.equal(s.tick(csv + out + ready.replace('可洗印', '不可洗印')), true)
  assert.equal(s.snapshot(), '卷号\n007\n')
  assert.match(hitLabel(s.turn().schedule!.hit!), /007（已离开）/)
})
test('failed keys are held individually across restart and manual recovery never includes other completed records', (t) => {
  const s = setup(t)
  const a = csv + incoming + ready,
    b = a + '12,可洗印,4,乙,新件\n'
  const baseline = s.row().lastHash
  assert.equal(s.tick(a), true)
  s.finish('操作已拒绝')
  s.restart()
  assert.equal(s.row().lastHash, baseline)
  assert.equal(s.tick(a.replace('夜', '早')), false)
  assert.equal(s.tick(b), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['12'])
  s.finish()
  assert.equal(s.tick(b.replace('夜', '晨')), false)
  s.send({ kind: 'schedule.run', scheduleId: s.id })
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['010'])
  s.finish()
  assert.throws(() => s.send({ kind: 'schedule.run', scheduleId: s.id }), /没有新命中/)
})
test('a busy observation and a retry keep the original occurrence and take a fresh matching subset', (t) => {
  const s = setup(t, { ...watch, fields: ['组别'] })
  assert.equal(s.tick(csv + incoming + ready), true)
  const first = s.row().last?.occurrence
  assert.equal(s.tick(csv + incoming + ready.replace('乙', '丙')), false)
  s.finish('503 service unavailable')
  assert.ok(s.row().retryAt)
  s.restart()
  assert.equal(s.tick(csv + ready + incoming.replace('夜', '晚')), true)
  assert.equal(s.row().last?.occurrence, first)
  assert.equal(s.turn().schedule?.retry, true)
  assert.match(s.snapshot(), /外景,晚/)
  s.finish()
  assert.equal(s.tick(csv + ready.replace('乙', '丙') + incoming), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['007'])
  assert.equal(s.tick(csv + incoming + ready), false)
  s.finish()
  assert.equal(s.tick(), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['007'])
})
test('JSON uses literal keys, projected fields and a new baseline on rule edits, with sample races rejected', (t) => {
  const a = [
    { 卷号: '07', 状态: '可洗印', 余量: 3, 组别: '蓝' },
    { 卷号: 7, 状态: '待审', 余量: 9, 组别: '橙' },
  ]
  const old = JSON.stringify(a)
  const p = previewWatch('table.json', Buffer.from(old), watch)
  assert.deepEqual(
    p.examples.map((e) => [e.key, e.matches]),
    [
      ['07', true],
      ['7', false],
    ],
  )
  const s = setup(t, watch, old, 'table.json')
  const next = JSON.stringify([a[0], { ...a[1], 状态: '可洗印' }])
  assert.equal(s.tick(next), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['7'])
  const action = {
    ...s.action,
    scheduleId: s.id,
    revision: 1,
    source: { ...s.action.source, watch: { key: '卷号', where: [], fields: ['组别'] } },
  }
  assert.throws(() => s.send({ ...action, sampleHash: p.hash }), /预览后/)
  s.send({ ...action, sampleHash: digest(next) })
  s.finish()
  assert.equal(s.row().success, undefined)
  assert.equal(s.tick(next), false)
  assert.equal(s.tick(next.replace('橙', '红')), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['7'])
  s.send({ kind: 'schedule.remove', scheduleId: s.id, revision: s.row().revision })
  assert.equal(s.db.get('observations', s.id), undefined)
})

for (const changed of [false, true])
  test(
    'Pi proposes a rule, preview uses the actual attachment and binds approval to the sample · ' +
      changed,
    async (t) => {
      const dir = temp(t),
        file = join(dir, 'film.csv')
      writeFileSync(file, csv + ready + out)
      const a = await agent(t, (_, i) =>
        i === 0
          ? {
              tool: 'plan_recurring',
              args: {
                name: '洗印提醒',
                attachment: 1,
                watch,
                mode: 'reminder',
                prompt: '送洗印',
                cron: '0 8 * * *',
                timezone: 'UTC',
              },
            }
          : { text: changed ? '样本变化，请重新提供。' : '已确认。' },
      )
      const ref = capture(a.db, connectRoot(a.db, dir).id, 'film.csv')
      const { taskId, turnId } = a.send({
        kind: 'task.start',
        agentId: 'default',
        text: '每天八点按卷号，只在状态变为可洗印且余量至少二时提醒我。',
        files: [ref.id],
      })
      const load = () => a.db.require('turns', turnId!)
      await until(() => load().status !== 'running', 'permission')
      const q = load().requests.at(-1)
      assert.ok(q && q.options?.includes('允许一次'), JSON.stringify(load().steps))
      assert.match(q.detail!, /符合 · 007/)
      assert.match(q.detail!, /不符合 · 010/)
      if (changed) writeFileSync(file, csv + ready + incoming)
      assert.equal(a.db.list('schedules').length, 0)
      a.send({
        kind: 'request.respond',
        taskId: taskId!,
        turnId: turnId!,
        requestId: q.id,
        revision: q.revision,
        answer: '允许一次',
      })
      const done = await a.result(taskId!)
      assert.equal(a.db.list('schedules').length, changed ? 0 : 1, JSON.stringify(done.steps))
      if (!changed) {
        const row = a.db.list('schedules')[0]!
        assert.deepEqual(row.source?.watch, watch)
        assert.equal(row.model, 'workbench')
        writeFileSync(file, csv + incoming + ready)
        a.work.tick(row.next!)
        const hit = await a.result(a.db.require('schedules', row.id).last!.taskId!)
        assert.match(hit.reply, /010/)
        assert.doesNotMatch(hit.reply, /007/)
        assert.equal(a.calls.length, 2)
      }
    },
  )

test('a late retry settles only its own held keys, even after a different subject ran', (t) => {
  const s = setup(t)
  const first = csv + incoming + ready
  assert.equal(s.tick(first), true)
  const { taskId, turnId } = s.row().last!
  s.finish('未能交付')
  s.restart()
  assert.equal(s.tick(first.replace('夜', '早')), false)
  assert.equal(s.tick(first + '12,可洗印,4,乙,新件\n'), true)
  const latest = s.row().last!
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['12'])
  s.send({ kind: 'run.retry', taskId: taskId!, turnId: turnId! })
  s.work.finish(turnId!, { status: 'done', reply: '补办成功' }, 2)
  assert.equal(s.row().last?.turnId, latest.turnId)
  assert.equal(s.row().last?.state, 'active')
  s.finish('另一件尚未完成')
  s.restart()
  s.send({ kind: 'schedule.run', scheduleId: s.id })
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['12'])
  s.finish()
  assert.throws(() => s.send({ kind: 'schedule.run', scheduleId: s.id }), /没有新命中/)
  assert.equal(s.tick(csv + ready), false)
  assert.equal(s.tick(first), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['010'])
})

test('a failed job cannot mask a different record leaving and re-entering the condition', (t) => {
  const s = setup(t)
  assert.equal(s.tick(csv + incoming), true)
  s.finish('未能交付')
  s.restart()
  assert.equal(s.tick(csv + incoming + ready), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['007'])
})

test('a delayed retry of a departure must not put the departed key back into the baseline', (t) => {
  const s = setup(t, { ...watch, event: 'leave' })
  assert.equal(s.tick(csv + out), true)
  const { taskId, turnId } = s.row().last!
  s.finish('未能交付')
  assert.equal(s.tick(csv + out.replace('未够', '待处理')), false)
  s.restart()
  s.send({ kind: 'run.retry', taskId: taskId!, turnId: turnId! })
  s.work.finish(turnId!, { status: 'done', reply: '补办成功' }, 2)
  assert.throws(() => s.send({ kind: 'schedule.run', scheduleId: s.id }), /没有新命中/)
  assert.equal(s.tick(csv + ready + out), false)
  assert.equal(s.tick(csv + out), true)
  assert.deepEqual(s.turn().schedule?.hit?.keys, ['007'])
})

test('the tool asks for an explicit repeat instruction in the current request, not a list of ignored columns', () => {
  const extra = (quote: string, columns = ['组别']) => ({
    ...watch,
    alsoOnChange: { columns, quote },
  })
  const text = '只在新满足时提醒。分组变了也不要通知，忽略组别和备注的变化。'
  for (const rule of [
    { ...watch, fields: ['组别'] },
    extra('组别有变动也要提醒'),
    extra('忽略组别和备注的变化'),
    extra('组别'),
  ])
    assert.throws(() => proposedWatch(rule, { text }), /新满足/)
  assert.throws(
    () => proposedWatch(extra('组别改变也提醒'), { text: '别在组别改变也提醒。' }),
    /新满足/,
  )
  const quote = '组别有变动也要提醒'
  const command = '先筛选达标记录。' + quote + '，备注不必提醒。'
  assert.throws(() => proposedWatch(extra(quote, ['组别', '备注']), { text: command }), /新满足/)
  assert.throws(
    () =>
      proposedWatch(extra(quote), {
        text: command,
        correction: {
          text: '后来改了，不需要重复通知。',
          files: [],
          revision: 1,
          state: 'applied',
        },
      }),
    /新满足/,
  )
  assert.deepEqual(proposedWatch(extra(quote), { text: command }), {
    quote,
    rule: { ...watch, fields: ['组别'] },
  })
  const english = 'also notify when room changes'
  assert.throws(() => proposedWatch(extra(english, ['room']), { text: 'Do not ' + english }), /新满足/)
  assert.deepEqual(proposedWatch(extra(english, ['room']), { text: english }).rule.fields, ['room'])
})

test('a contradictory repeat trigger is corrected before permission and the approved receipt describes the real rule', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'film.csv'), csv + ready + out)
  const quote = '组别变动也要提醒'
  const a = await agent(t, (_, i) =>
    i < 2
      ? {
          tool: 'plan_recurring',
          args: {
            name: '到件提醒',
            mode: 'reminder',
            prompt: '有新记录，请提醒用户安排取件。',
            cron: '0 7 * * *',
            timezone: 'UTC',
            watch: {
              ...watch,
              alsoOnChange:
                i === 0
                  ? { columns: ['备注'], quote: '备注变更也不用提醒' }
                  : { columns: ['组别'], quote },
            },
          },
        }
      : { text: '已确认。' },
  )
  const ref = capture(a.db, connectRoot(a.db, dir).id, 'film.csv')
  const info = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '每天七点看附件。卷号满足要求时安排取件。' + quote + '，备注变更也不用提醒。',
    files: [ref.id],
  })
  const taskId = info.taskId!,
    turnId = info.turnId!
  const load = () => a.db.require('turns', turnId)
  await until(() => load().status !== 'running', 'permission')
  const q = load().requests.at(-1)
  assert.ok(q, JSON.stringify(load().steps))
  assert.equal(load().requests.length, 1)
  assert.equal(a.db.list('schedules').length, 0)
  assert.match(q.detail!, /额外触发依据 · “组别变动也要提醒”/)
  assert.match(q.detail!, /符合条件时「组别」变化/)
  assert.doesNotMatch(q.detail!, /符合条件时「备注」变化/)
  a.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: '允许一次',
  })
  const done = await a.result(taskId)
  const saved = a.db.list('schedules')[0]!
  assert.deepEqual(saved.source?.watch, { ...watch, fields: ['组别'] })
  assert.match(done.steps.at(-1)?.summary ?? '', /实际触发条件/)
  assert.match(q.detail!, /通知正文　有新记录，请安排取件。/)
  assert.equal(saved.text, '/提醒 有新记录，请安排取件。')
  assert.equal(reminderBody('请提醒用户取件', { text: '正文就写「请提醒用户取件」' }), '请提醒用户取件')
})

test('the same rejected monitoring proposal cannot consume the remaining turn in a loop', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'film.csv'), csv + ready + out)
  const a = await agent(t, (_, i) =>
    i < 5
      ? {
          tool: 'plan_recurring',
          args: {
            name: '到件',
            mode: 'reminder',
            prompt: '通知收件',
            cron: '0 7 * * *',
            timezone: 'UTC',
            watch: { ...watch, alsoOnChange: { columns: ['备注'], quote: '备注变化也要提醒' } },
          },
        }
      : { text: '没有执行。' },
  )
  const file = capture(a.db, connectRoot(a.db, dir).id, 'film.csv')
  const { taskId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '每天查看状态，备注变化不提醒。',
    files: [file.id],
  })
  const done = await a.result(taskId!)
  assert.equal(a.db.list('schedules').length, 0)
  assert.equal(done.requests.length, 0)
  assert.equal(done.steps.filter((s) => s.name === 'plan_recurring' && s.status === 'error').length, 2)
  assert.ok(a.calls.length <= 3)
  assert.match(done.reply, /未执行|没有执行|请核对|重复尝试|省略/)
})

test('the receipt distinguishes an entry from a tracked update in the same batch', (t) => {
  const rule = { ...watch, fields: ['组别'] }
  const s = setup(t, rule)
  assert.equal(s.tick(csv + incoming + ready.replace('乙', '丙')), true)
  const hit = s.turn().schedule!.hit!
  assert.equal(hitLabel(hit), '2 条 · 010（新满足）、007（持续符合，跟踪列变化）')
  s.restart()
  assert.equal(hitLabel(s.row().last!.hit!), hitLabel(hit))
  const text = '达标后请安排取件。组别更改也要通知。'
  const body = '刚变成可洗印，请安排取件。'
  assert.equal(reminderBody(body, { text }, rule), '请安排取件。')
  assert.equal(reminderBody(body, { text: '请原样提醒「' + body + '」' }, rule), body)
  assert.equal(reminderBody('原件要复查，请安排取件。', { text }, rule), '原件要复查，请安排取件。')
})
