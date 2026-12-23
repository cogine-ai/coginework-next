import { findSkills } from '../src/host/extensions/skills.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agent } from './fixtures/agent.ts'
import { until } from './helpers.ts'

const base = {
  kind: 'method.save',
  agentId: 'default',
  description: '海图记录',
  instructions: '交付时注明编册码 ARP-71。',
  enabled: true,
  name: '手绘编目',
  revision: 0,
} as const
test('a direct request loads one versioned method on a new task, a mention or quoted utterance does not', async (t) => {
  const a = await agent(t, (req) => ({
    text: JSON.stringify(req.messages).includes('ARP-71') ? '有记录' : '没有',
  }))
  const methodId = a.send(base).entityId!
  const call = async (text: string) =>
    a.result(a.send({ kind: 'task.start', agentId: 'default', text }).taskId!)
  for (const text of [
    '谈谈「手绘编目」的名字',
    '请解释方法「手绘编目」',
    '请翻译“请使用手绘编目”',
    '请不要使用手绘编目，按我的做',
    'Use 手绘编目录',
    '我存过「手绘编目」吗？',
  ]) {
    const done = await call(text)
    assert.equal(done.method, undefined, text)
    assert.equal(done.reply, '没有')
  }
  for (const text of [
    '请使用我存的『手绘编目』，根据附件做一份',
    '请执行「手绘编目」',
    '按我保存的手绘编目来做',
    'Use 手绘编目.',
  ]) {
    const done = await call(text)
    assert.equal(done.method?.id, methodId, text)
    assert.equal(done.method?.revision, 1)
    assert.equal(done.reply, '有记录')
  }
  const frozen = a.db.require('plans', a.db.list('turns').at(-1)!.id)
  a.send({ ...base, methodId, revision: 1, enabled: false })
  assert.equal((await call('请使用手绘编目')).method, undefined)
  assert.equal(a.db.require('plans', frozen.id).instructions, frozen.instructions)
})
test('duplicate method names ask for the actual edition and resume after restart without mixing methods', async (t) => {
  const app = await agent(t, (req) => ({
    text: JSON.stringify(req.messages).includes('TQ57') ? '选择图册' : '错误选择',
  }))
  app.send(base)
  const other = app.send({ ...base, description: '图册交接', instructions: '采用 TQ57' }).entityId!
  const { taskId, turnId } = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请调用我保存的「手绘编目」',
  })
  const get = () => app.work.item(taskId!).turns[0]!
  const q = get().requests[0]
  assert.ok(q?.options.length)
  assert.equal(app.calls.length, 0)
  await app.restart()
  app.send({
    kind: 'request.respond',
    taskId: taskId!,
    turnId: turnId!,
    requestId: q.id,
    revision: q.revision,
    answer: q.options.find((s) => s.includes('图册'))!,
  })
  const done = await app.result(taskId!)
  assert.equal(done.method?.id, other)
  assert.equal(done.reply, '选择图册')
  assert.doesNotMatch(JSON.stringify(app.calls[0]?.messages), /ARP-71/)
})
test('on-demand discovery exposes the current assistant only, and it does not invoke a method', async (t) => {
  let ref = ''
  const a = await agent(t, (req, i) => {
    if (!i) return { tool: 'find_methods', args: { query: '海图' } }
    if (i === 1) {
      const body = req.messages.findLast((m) => m.role === 'tool')?.content ?? ''
      ref = body.match(/"ref":"([^"]+)"/)?.[1] ?? ''
      return { tool: 'find_methods', args: { ref } }
    }
    return { text: '已比较。' }
  })
  const other = a.send({
    kind: 'agent.save',
    revision: 0,
    name: '他人',
    color: 'pine',
    instructions: '负责其他任务',
    memory: '',
  }).entityId!
  a.send({ ...base, agentId: other, instructions: 'other-agent', name: '秘密的海图' })
  a.send(base)
  const done = await a.result(
    a.send({ kind: 'task.start', agentId: 'default', text: '有哪些海图相关的方法？只告诉我适用范围。' })
      .taskId!,
  )
  assert.equal(done.method, undefined)
  assert.equal(done.steps[1]?.status, 'done', JSON.stringify(done.steps))
  assert.match(JSON.stringify(a.calls.at(-1)!.messages), /ARP-71/)
  assert.doesNotMatch(JSON.stringify(a.calls), /other-agent|秘密的海图/)
})
test('a message edited while queued drops auto-selection without dropping explicit manual selections', async (t) => {
  const app = await agent(t, (_, i) =>
    !i ? { tool: 'ask_user', args: { question: '用哪一版？' } } : { text: '好' },
  )
  const methodId = app.send(base).entityId!
  const taskId = app.send({ kind: 'task.start', agentId: 'default', text: '先问我一个问题。' }).taskId!
  await until(() => app.work.item(taskId).task.status === 'waiting')
  for (const pinned of [false, true]) {
    const turnId = app.send({
      kind: 'task.send',
      taskId,
      methodId: pinned ? methodId : undefined,
      text: '请使用手绘编目',
    }).turnId!
    assert.equal(app.db.require('turns', turnId).method?.id, methodId)
    app.send({ kind: 'queue.edit', taskId, turnId, revision: 0, text: '请单独回答' })
    assert.equal(!!app.db.require('turns', turnId).method, pinned)
    assert.equal(app.db.require('plans', turnId).instructions.includes('ARP-71'), pinned)
  }
})

test('an agent can open read-only research for independent evidence without a magic phrase', async (t) => {
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'more_tools', args: { group: 'research' } }
    if (i === 1)
      return {
        tool: 'delegate_research',
        args: { tasks: [{ question: '核对包装尺寸' }, { question: '核对参观人数' }] },
      }
    return { text: '查阅完成' }
  })
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '帮忙整理这次出行的物资和名单。',
  }).taskId!
  const done = await app.result(id)
  assert.ok(!app.calls[0]?.tools?.some((t) => t.function.name === 'delegate_research'))
  assert.ok(app.calls[1]?.tools?.some((t) => t.function.name === 'delegate_research'))
  assert.deepEqual(
    done.delegations?.map((d) => d.state),
    ['done', 'done'],
    JSON.stringify(done.steps),
  )
  for (const child of done.delegations ?? []) assert.ok(app.db.require('plans', child.turnId).reader)
})
test('declining extra assistants also prevents dynamic expansion', async (t) => {
  const app = await agent(t, (_, i) =>
    !i ? { tool: 'more_tools', args: { group: 'research' } } : { text: '遵照要求' },
  )
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请自己完成，别分头查。',
  }).taskId!
  const done = await app.result(id)
  assert.equal(done.steps[0]?.status, 'error')
  assert.equal(app.db.list('tasks').length, 1)
})

test('a skill beyond the preview can be found by text only in the instructions and read via the same ref', async (t) => {
  const app = await agent(t, (req, i) => {
    if (!i) return { tool: 'find_skills', args: { query: '交印簿' } }
    const found = req.messages.find((m) => m.role === 'tool')?.content ?? ''
    const ref = /"ref":"([0-9a-f]{12})"/.exec(found)?.[1]
    if (i === 1) return { tool: 'read_skill', args: { ref } }
    if (i === 2) return { tool: 'read_skill', args: { ref, path: 'rules/paper.md' } }
    if (i === 3) return { tool: 'read_skill', args: { ref, version: 'old' } }
    return { text: '取样要求已核对' }
  })
  const { runtime } = app
  for (let i = 1; i <= 14; i++)
    await runtime.manageExtensions({
      kind: 'skill',
      revision: runtime.extensionView.revision,
      id: 'guide-' + i,
      markdown: '---\nname: 归档' + i + '\ndescription: 编册\n---\n按序号排列。',
    })
  await runtime.manageExtensions({
    kind: 'skill',
    revision: runtime.extensionView.revision,
    id: 'zz-paper',
    markdown:
      '---\nname: 工坊留样\ndescription: 记录纸张\n---\n交印簿的纸质留样见[细则](rules/paper.md)。',
    documents: [{ path: 'rules/paper.md', text: '记录留存码 TZ-316。' }],
  })
  const turn = await app.result(
    app.send({ kind: 'task.start', agentId: 'default', text: '查一份留存细则。' }).taskId!,
  )
  assert.doesNotMatch(JSON.stringify(app.calls[0]?.messages), /交印簿|TZ-316|zz-paper/)
  assert.deepEqual(
    turn.steps.map((s) => s.status),
    ['done', 'done', 'done', 'error'],
    JSON.stringify(turn.steps),
  )
  assert.match(JSON.stringify(app.calls.at(-1)?.messages), /TZ-316/)
  assert.match(turn.steps[1]!.summary, /ref=.{12}/)
})
test('different clear requests for independent readers surface the same capability on the first turn', async (t) => {
  const app = await agent(t, () => ({ text: '待核对' }))
  for (const text of [
    '让两个智能体分别核实。',
    '两位助手请各看一份。',
    '安排两名研究员查证。',
    '委托子助手检查。',
    'Have two independent agents verify the records.',
    'Delegate one check.',
    'Ask three agents to compare.',
  ]) {
    const id = app.send({ kind: 'task.start', agentId: 'default', text }).taskId!
    await app.result(id)
    assert.ok(
      app.calls.at(-1)?.tools?.some((t) => t.function.name === 'delegate_research'),
      text,
    )
  }
})

test('on-demand search locates a Chinese phrase only present in a skill reference, then reads its pinned contents', async (t) => {
  const app = await agent(t, (req, i) => {
    if (!i) return { tool: 'find_skills', args: { query: '留存码' } }
    const found = req.messages.find((m) => m.role === 'tool')?.content ?? ''
    const ref = /"ref":"([0-9a-f]{12})"/.exec(found)?.[1]
    if (i === 1) return { tool: 'read_skill', args: { ref, path: 'rules/sample.md' } }
    return { text: '找到留存码了' }
  })
  await app.runtime.manageExtensions({
    kind: 'skill',
    revision: app.runtime.extensionView.revision,
    id: 'paper',
    markdown: '---\nname: 工坊留样\ndescription: 记录纸张\n---\n[细则](rules/sample.md)',
    documents: [{ path: 'rules/sample.md', text: '留存码 TZ-316。' }],
  })
  const turn = await app.result(
    app.send({ kind: 'task.start', agentId: 'default', text: '留存码是什么？' }).taskId!,
  )
  assert.doesNotMatch(JSON.stringify(app.calls[0]?.messages), /TZ-316/)
  assert.match(turn.steps[0]!.summary, /"path":"rules\/sample.md"/)
  assert.doesNotMatch(JSON.stringify(app.calls[1]?.messages), /TZ-316/)
  assert.match(turn.steps[1]!.summary, /TZ-316/)
})
test('skill search verifies only bounded text pages and marks approximate or incomplete matches', () => {
  const name = '目录',
    skill = {
      id: 'list',
      version: '1',
      name,
      description: '安装手册',
      body: '指南',
      documents: [
        'scripts/index.js',
        'assets/photo.png',
        'references/one.md',
        'references/two.md',
        'references/big.md',
      ].map((path, i) => ({ path, bytes: i === 4 ? 3_000_000 : 4 })),
    }
  const reads: string[] = []
  const result = findSkills([skill], '新落款规则', 0, (_, p) => {
    reads.push(p)
    if (p.endsWith('one.md')) throw new Error('changed')
    return '落款需加签名'
  })
  assert.deepEqual(reads, ['references/one.md', 'references/two.md'])
  assert.equal(result.approximate, true)
  assert.ok(result.incomplete)
  assert.equal(result.results[0]?.path, 'references/two.md')
  const exact = findSkills(
    [skill, { ...skill, id: 'other', name: '新落款规则' }],
    '新落款规则',
    0,
    () => '落款',
  )
  assert.deepEqual(
    exact.results.map((r) => r.id),
    ['other'],
  )
  assert.equal(exact.approximate, undefined)
  assert.equal(
    findSkills([skill], '', 0, () => {
      throw Error()
    }).incomplete,
    undefined,
  )
})

test('a body-only miss keeps one short linked guide in view without changing the scope of the search', async (t) => {
  const path = 'guides/receipt.md'
  const body = '按样本[核对领取要求](' + path + ')。'
  const text = '常温样本保存到 17:30，登记银卡。冷冻样本封存后登记绿卡，送北侧冰柜。'
  const app = await agent(t, (req, i) => {
    if (!i) return { tool: 'find_skills', args: { query: '冷冻样本' } }
    const response = req.messages.find((m) => m.role === 'tool')!.content
    const ref = JSON.parse(response).results[0].ref
    if (i === 1) return { tool: 'read_skill', args: { ref, path } }
    if (i === 2) return { tool: 'read_skill', args: { ref, query: '冷冻样本' } }
    if (i === 3) return { tool: 'read_skill', args: { ref, path, query: '冷藏记录' } }
    return { text: '用绿卡，送北侧冰柜。' }
  })
  await app.runtime.manageExtensions({
    kind: 'skill',
    revision: app.runtime.extensionView.revision,
    id: 'receipts',
    markdown: '---\nname: 样本登记\ndescription: 样本领取流程\n---\n' + body,
    documents: [{ path, text }],
  })
  const turn = await app.result(
    app.send({
      kind: 'task.start',
      agentId: 'default',
      text: '请查样本登记，冷冻样本用哪张卡，送去哪里？',
    }).taskId!,
  )
  assert.deepEqual(
    turn.steps.map((s) => s.status),
    ['done', 'done', 'done', 'done'],
  )
  assert.doesNotMatch(JSON.stringify(app.calls[1]?.messages), /北侧冰柜/)
  const [, guide, main, miss] = turn.steps
  assert.ok(guide!.summary.includes(body))
  assert.match(guide!.summary, /附页 guides\/receipt.md/)
  assert.match(main!.summary, /技能正文中（不含附页）没有逐字匹配/)
  assert.match(main!.summary, /同一版本附页全文/)
  assert.match(miss!.summary, /仅在这份附页中没有逐字匹配/)
  for (const s of [guide, main, miss]) assert.ok(s!.summary.includes(text))
  const excerpts = app.calls.at(-1)!.messages.filter((m) => m.role === 'tool')
  assert.doesNotMatch(excerpts[0]!.content, /本次读取结束/)
  for (const { content } of excerpts.slice(1)) {
    assert.ok(content.includes(text))
    assert.ok(content.indexOf('本次读取结束') > content.indexOf(text))
    assert.match(content, /区分正文与附页/)
  }
})

test('reading the skill body never implicitly opens multiple, large, or unlinked references', async (t) => {
  const app = await agent(t, (_, i) =>
    i % 2 === 0 ? { tool: 'read_skill', args: { query: '缺失的词' } } : { text: '查阅结束。' },
  )
  for (const [id, body, documents] of [
    [
      'two',
      '[甲](a.md) [乙](b.md)',
      [
        { path: 'a.md', text: '附页甲' },
        { path: 'b.md', text: '附页乙' },
      ],
    ],
    ['large', '[甲](a.md)', [{ path: 'a.md', text: '附页甲'.repeat(1600) }]],
    ['implicit', '只查正文。', [{ path: 'references/a.md', text: '附页甲' }]],
  ] as [string, string, { path: string; text: string }[]][]) {
    const installed = await app.runtime.manageExtensions({
      kind: 'skill',
      revision: app.runtime.extensionView.revision,
      id,
      markdown: '---\nname: 采集' + id + '\ndescription: 记录说明\n---\n' + body,
      documents,
    })
    const selected = installed.entries.find((e) => e.id === id)!
    assert.equal(selected.documentCount, documents.length)
    const turn = await app.result(
      app.send({
        kind: 'task.start',
        agentId: 'default',
        text: '查这份技能。',
        skill: { id, version: selected.version! },
      }).taskId!,
    )
    const step = turn.steps[0]!
    assert.equal(step.status, 'done')
    assert.doesNotMatch(JSON.stringify(app.calls.at(-1)?.messages), /附页甲|附页乙/)
    assert.match(step.summary, /仅在技能正文中/)
    assert.ok(step.summary.includes(documents[0]!.path), id)
  }
})
