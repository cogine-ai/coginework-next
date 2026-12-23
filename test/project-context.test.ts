import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp, until } from './helpers.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import { evidence } from '../src/host/runtime/evidence.ts'
import { contextNote } from '../src/host/project-context.ts'
import { localDay } from '../src/protocol/memory.ts'
import { applicable } from '../src/host/preferences.ts'

test('opt-in preference proposal shows a scope and date, approval does not leak even to another project with the same name', async (t) => {
  const at = new Date()
  const day = localDay(at)
  const a = await agent(t, (_, i) =>
    i === 0
      ? {
          tool: 'remember_preference',
          args: { preference: '钢琴用雾紫标记', scope: 'project', rootId: '房间', expires: day },
        }
      : { text: '好的' },
  )
  const roots = [1, 2].map(() => {
    const d = join(temp(t), '房间')
    mkdirSync(d)
    return connectRoot(a.db, d)
  })
  const first = roots[0]!.id,
    second = roots[1]!.id
  const r = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请记住偏好，仅在本项目，截至 ' + day + '，钢琴用雾紫标记',
    roots: [first],
  })
  const taskId = r.taskId!,
    turnId = r.turnId!
  const q = await until(() => a.work.item(taskId).turns[0]?.requests[0])
  assert.match(q.detail, /仅在项目/)
  assert.match(q.detail, new RegExp(day))
  assert.equal(a.db.require('agents', 'default').conditions, undefined)
  a.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: '允许一次',
  })
  await a.result(taskId)
  await a.restart()
  const profile = a.db.require('agents', 'default')
  const rule = profile.conditions?.[0]
  assert.equal(rule?.target, first)
  assert.equal(rule?.source?.turnId, turnId)
  assert.equal(profile.memory, '')
  const task = a.work.item(taskId).task
  assert.equal(applicable(profile, task, +at).length, 1)
  const tomorrow = +new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1)
  assert.equal(applicable(profile, task, tomorrow).length, 0)
  const ask = async (roots: string[]) => {
    const t = await a.result(
      a.send({ kind: 'task.start', agentId: 'default', text: '今日要用什么颜色？', roots }).taskId!,
    )
    return { t, input: JSON.stringify(a.calls.at(-1)!.messages) }
  }
  const here = await ask([first])
  assert.match(here.input, /雾紫/)
  assert.doesNotMatch(contextNote(a.db, here.t, tomorrow), /雾紫/)
  assert.doesNotMatch((await ask([second])).input, /雾紫/)
  assert.doesNotMatch((await ask([first, second])).input, /雾紫/)
  const saved = {
    kind: 'agent.save',
    agentId: profile.id,
    revision: profile.revision,
    memory: '仅限房间，截至 2022-03-01 用蔷薇红\n默认使用短句',
    instructions: profile.instructions,
    name: profile.name,
    color: profile.color,
    conditions: [],
  } as const
  a.send({ ...saved, conditions: [] })
  const after = (await ask([first])).input
  assert.doesNotMatch(after, /雾紫|蔷薇红/)
  assert.match(after, /默认使用短句/)
  assert.doesNotMatch(contextNote(a.db, here.t, +at), /雾紫/)
})
test('same-path project guides update at queue admission, preserve old evidence only for comparison and respect explicit task scope', async (t) => {
  const gate = Promise.withResolvers<void>()
  const a = await agent(t, (_, i) =>
    i === 0 ? { text: '收到', beforeHeaders: gate.promise } : { text: '核实完毕' },
  )
  t.after(() => gate.resolve())
  const dir = temp(t),
    file = join(dir, 'AGENTS.md')
  const root = connectRoot(a.db, dir)
  writeFileSync(file, '第一版 水轮机 校验码 WC-015')
  const r = a.send({ kind: 'task.start', agentId: 'default', text: '查水轮机校验码', roots: [root.id] })
  const taskId = r.taskId!,
    turnId = r.turnId!
  await until(() => a.calls.length === 1)
  assert.match(JSON.stringify(a.calls[0]), /WC-015/)
  a.send({ kind: 'task.send', taskId, whenBusy: 'queue', text: '与前一版相比校验码有什么变化？' })
  a.send({
    kind: 'agent.preference',
    scope: 'task',
    agentId: 'default',
    revision: 1,
    taskId,
    turnId,
    preference: '加注设备别名 ZEPHYR',
  })
  writeFileSync(file, '第二版 水轮机 校验码 SK-628')
  gate.resolve()
  const compared = await a.result(taskId)
  assert.equal(compared.continueFrom, turnId)
  const input = JSON.stringify(a.calls[1])
  assert.match(input, /SK-628/)
  assert.match(input, /WC-015/)
  assert.match(input, /ZEPHYR/)
  const e = evidence(a.db, compared)
  assert.deepEqual(
    e.coverage.sources.map((s) => s.policy),
    ['current', 'history'],
  )
  assert.equal(new Set(e.coverage.sources.map((s) => s.hash)).size, 2)
  const third = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '查水轮机校验码',
    roots: [root.id],
  })
  await a.result(third.taskId!)
  assert.doesNotMatch(JSON.stringify(a.calls[2]), /WC-015|ZEPHYR/)
  assert.match(JSON.stringify(a.calls[2]), /SK-628/)
})
test('a project example cannot enter memory by accident, while an explicit user value can', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'AGENTS.md'), '当季代号 JUNIPER-93，每周更新。')
  const proposal = (preference: string) => ({
    tool: 'remember_preference',
    args: { scope: 'project', preference },
  })
  const a = await agent(
    t,
    (_, i) => [proposal('代号 JUNIPER-93 前加星期'), proposal('代号前加星期')][i] ?? { text: '好的' },
  )
  const roots = [connectRoot(a.db, dir).id]
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请记住仅在当前项目，代号前加星期',
    roots,
  }) as { taskId: string; turnId: string }
  const q = await until(() => a.work.item(taskId).turns[0]?.requests[0])
  assert.match(q.detail, /代号前加星期/)
  assert.doesNotMatch(q.detail, /JUNIPER/)
  a.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: '允许一次',
  })
  const turn = await a.result(taskId)
  assert.match(turn.steps[0]!.summary, /具体取值/)
  assert.equal(turn.requests.length, 1)
  assert.equal(a.db.require('agents', 'default').conditions?.[0]?.preference, '代号前加星期')
  const next = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '仅在本项目记住 JUNIPER-93 是首次样本',
    roots,
  })
  await a.result(next.taskId!)
  a.send({
    kind: 'agent.preference',
    agentId: 'default',
    taskId: next.taskId!,
    turnId: next.turnId!,
    revision: 2,
    preference: '首次样本为 JUNIPER-93',
  })
  assert.equal(a.db.require('agents', 'default').conditions?.length, 2)
})

test('current project facts are followed by active preferences from broadest to most specific regardless of save order', async (t) => {
  const dir = temp(t)
  const file = join(dir, 'AGENTS.md')
  writeFileSync(file, '编号 843B')
  const a = await agent(t, () => ({ text: '知道了' }))
  const roots = [connectRoot(a.db, dir).id]
  const { taskId } = a.send({ kind: 'task.start', agentId: 'default', roots, text: '查询编号' })
  await a.result(taskId!)
  const profile = a.db.require('agents', 'default')
  const expires = localDay(new Date())
  a.send({
    kind: 'agent.save',
    agentId: profile.id,
    name: profile.name,
    color: profile.color,
    instructions: profile.instructions,
    revision: profile.revision,
    memory: '',
    conditions: [
      { scope: 'task', target: taskId!, preference: '只用一行' },
      { scope: 'assistant', expires, preference: '默认中文' },
      { scope: 'project', target: roots[0]!, preference: '附注「瑞香」' },
    ],
  })
  writeFileSync(file, '编号 206C')
  a.send({ kind: 'task.send', taskId: taskId!, text: '按照我的偏好再发一次现行编号。' })
  const active = await a.result(taskId!)
  const note = contextNote(a.db, active, Date.now())
  assert.doesNotMatch(note, /843B/)
  assert.match(note, /206C[\s\S]+默认中文[\s\S]+附注「瑞香」[\s\S]+只用一行/)
  const input = JSON.stringify(a.calls.at(-1)!.messages)
  assert.match(input, /206C.*附注「瑞香」.*只用一行.*按照我的偏好/)
  assert.equal(input.split('附注「瑞香」').length, 2)
  assert.equal(profile.instructions, a.db.require('agents', 'default').instructions)
})

test('no silent broadening on ambiguous or conflicting preference boundaries', async (t) => {
  const a = await agent(t, () => ({ text: '好' }))
  const roots = [connectRoot(a.db, temp(t)).id, connectRoot(a.db, temp(t)).id]
  const { taskId, turnId } = a.send({ kind: 'task.start', agentId: 'default', text: '值班提示', roots })
  await a.result(taskId!)
  const pref = {
    kind: 'agent.preference',
    taskId: taskId!,
    turnId: turnId!,
    agentId: 'default',
    preference: '演出别名绿藤',
    revision: 1,
  } as const
  assert.throws(() => a.send({ ...pref, scope: 'project' }), /目录/)
  assert.throws(() => a.send({ ...pref, scope: 'project', rootId: 'elsewhere' }), /目录/)
  assert.throws(
    () => a.send({ ...pref, preference: '截至 2030-08-10 临时启用', expires: '2030-10-10' }),
    /截止/,
  )
  assert.throws(
    () => a.send({ ...pref, preference: '只在「其他组」项目加签', rootId: roots[0] }),
    /目录/,
  )
  a.send({ ...pref, preference: '仅限本项目，截止 2020-01-01 采用粉色', rootId: roots[1] })
  assert.equal(a.db.require('agents', 'default').memory, '')
  assert.equal(a.db.require('agents', 'default').conditions?.[0]?.expires, '2020-01-01')
})

for (const allow of [true, false])
  test(
    'a claimed preference needs a real tool receipt and a single explicit decision · ' + allow,
    async (t) => {
      const a = await agent(t, (_req, i) =>
        i === 1
          ? { tool: 'remember_preference', args: { preference: '卡片默认使用朱红', scope: 'project' } }
          : { text: '已记住这个偏好。' },
      )
      const root = connectRoot(a.db, temp(t))
      const result = a.send({
        kind: 'task.start',
        agentId: 'default',
        text: '请记住本项目的偏好，卡片默认使用朱红',
        roots: [root.id],
      })
      const taskId = result.taskId!,
        turnId = result.turnId!
      const q = await until(() => a.work.item(taskId).turns[0]?.requests[0])
      assert.equal(q.kind, 'permission')
      assert.equal(a.db.require('agents', 'default').conditions, undefined)
      assert.doesNotMatch(JSON.stringify(a.calls[1]!.messages), /已记住这个偏好/)
      a.send({
        kind: 'request.respond',
        taskId,
        turnId,
        requestId: q.id,
        revision: q.revision,
        answer: allow ? '允许一次' : '拒绝',
      })
      const row = await a.result(taskId)
      assert.equal(row.requests.length, 1)
      assert.equal(a.calls.length, 3)
      assert.equal(row.preferenceGap, undefined)
      assert.equal(row.reply, allow ? '已记住这个偏好。' : '这条偏好尚未保存。')
      assert.equal(
        a.db.require('agents', 'default').conditions?.[0]?.target,
        allow ? root.id : undefined,
      )
    },
  )

test('two unsupported claims leave a visible gap instead of an invented memory, without retrying forever', async (t) => {
  const a = await agent(t, () => ({ text: '已保存到长期记忆。' }))
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请记住一条偏好，使用色阶提示。',
  }).taskId!
  const row = await a.result(id)
  assert.equal(a.calls.length, 2)
  assert.equal(row.outcome?.state, 'partial')
  assert.match(row.outcome!.remaining[0]!.detail, /尚未保存/)
  assert.equal(row.reply, '这条偏好尚未保存。')
  assert.equal(a.db.require('agents', 'default').memory, '')
})

test('asking about a preference or opting out must not trigger a memory repair', async (t) => {
  const a = await agent(t, () => ({ text: '仅本次使用。' }))
  for (const text of [
    '告诉我现在的偏好。',
    '不要记住这种颜色。',
    '请记下手头三件事。',
    '按偏好输出答案，只发第一行。',
  ]) {
    const id = a.send({ kind: 'task.start', agentId: 'default', text }).taskId!
    const row = await a.result(id)
    assert.equal(row.preferenceRepair, undefined)
    assert.equal(row.preferenceGap, undefined)
    assert.equal(row.reply, '仅本次使用。')
  }
  assert.equal(a.calls.length, 4)
})

test('a repeated proposal cannot reopen a rejected preference in the same revision', async (t) => {
  const a = await agent(t, (_req, i) =>
    i < 2
      ? { tool: 'remember_preference', args: { preference: i ? '图题一律用桔色' : '图题采用桔色' } }
      : { text: '已记住。' },
  )
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请记住图题用桔色',
  }) as { taskId: string; turnId: string }
  const q = await until(() => a.work.item(taskId).turns[0]?.requests[0])
  assert.ok(q.preference)
  a.send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: q.id,
    revision: q.revision,
    answer: '拒绝',
  })
  const row = await a.result(taskId)
  assert.equal(row.requests.length, 1)
  assert.equal(a.calls.length, 3)
  assert.equal(row.reply, '这条偏好尚未保存。')
  assert.equal(a.db.require('agents', 'default').memory, '')
})
