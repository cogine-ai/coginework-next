import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { taskNotifications } from '../web/state/notifications.ts'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { attach, connectRoot } from '../src/host/files/resources.ts'

test('fresh source references stay actionable past eight batches and the agent can finish without a nudge from the user', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 16; i++)
    writeFileSync(
      join(root, 'sheet-' + i + '.md'),
      i < 15 ? '依据见 sheet-' + (i + 1) + '.md' : '核定批号 KT-87',
    )
  const app = await agent(t, (req, i) => {
    if (!i) return { tool: 'workspace_files', args: { root: '1' } }
    if (i <= 16 && req.tools?.some((v) => v.function.name === 'read_material'))
      return { tool: 'read_material', args: { source: 'sheet-' + (i - 1) + '.md' } }
    if (!req.messages.some((m) => m.role === 'tool' && m.content.includes('KT-87')))
      return { text: '尚未查到最终批号。' }
    return { text: '核定批号 KT-87，见 sheet-15.md' }
  })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '从 sheet-0.md 沿引用查到核定批号',
  }).taskId!
  const turn = await app.result(taskId)
  assert.equal(turn.steps.filter((s) => s.status === 'done' && s.reading).length, 16)
  assert.match(turn.reply, /KT-87/)
  assert.equal(turn.synthesis, undefined)
  assert.equal(app.work.item(taskId).turns.length, 1)
})

test('a reply and a goal awaiting acceptance have distinct outcomes in history and notifications', async (t) => {
  const app = await agent(t, () => ({ text: '本轮的记录已经发出。' }))
  const notices = taskNotifications()
  const watch = (id: string) => notices({ cursor: app.db.cursor, tasks: [app.work.item(id).task] })
  const id = app.send({ kind: 'task.start', agentId: 'default', text: '你知道中继站吗？' }).taskId!
  watch(id)
  const answer = await app.result(id)
  assert.equal(answer.outcome?.state, 'replied')
  assert.equal(watch(id)[0]?.title, '助手已回复')
  app.send({
    kind: 'goal.set',
    taskId: id,
    text: '清点中继站的仪表',
    target: '交付清单和序号',
    automatic: true,
    limit: 2,
  })
  watch(id)
  const submission = await app.result(id)
  const { task } = app.work.item(id)
  assert.equal(task.status, 'review')
  assert.equal(task.outcome?.state, 'review')
  assert.equal(submission.outcome?.remaining[0]?.kind, 'goal')
  assert.equal(watch(id)[0]?.title, '目标待你确认')
  app.send({
    kind: 'goal.close',
    taskId: id,
    goalId: task.goal!.id,
    revision: task.goal!.revision!,
    verdict: 'accept',
    evidence: '已从原始登记簿确认',
  })
  assert.equal(app.work.item(id).task.status, 'done')
  assert.equal(app.work.item(id).task.outcome?.state, 'delivered')
  assert.equal(app.work.item(id).turns.at(-1)?.outcome?.state, 'delivered')
})

test('turn limits preserve the last source as pending work and a continuation has an explicit parent', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 24; i++)
    writeFileSync(join(root, 'path-' + i + '.md'), '继续查阅 path-' + (i + 1) + '.md')
  const app = await agent(t, (req, i) => {
    if (i < 22 && req.tools?.some((v) => v.function.name === 'read_material'))
      return { tool: 'read_material', args: { source: 'path-' + i + '.md' } }
    return { text: i > 21 ? '据新资料已补充。' : '尚缺最后一项。' }
  })
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '按顺序追查移交依据，并给出完整批次与路径',
  }).taskId!
  const first = await app.result(id)
  assert.equal(first.status, 'done')
  assert.equal(first.outcome?.state, 'partial')
  assert.equal(app.work.item(id).task.status, 'partial')
  assert.match(first.outcome!.remaining[0]!.detail, /path-20\.md/)
  app.send({ kind: 'task.send', taskId: id, continueFrom: first.id, text: '继续处理缺项' })
  const second = await app.result(id)
  assert.equal(second.continueFrom, first.id)
  const request = app.calls.at(-1)!.messages.at(-1)!.content
  assert.match(request, /完整批次与路径/)
  assert.match(request, /path-20\.md/)
  assert.throws(
    () =>
      app.send({ kind: 'task.send', taskId: id, continueFrom: first.id, text: '另一台设备同时续办' }),
    /进展|最近/,
  )
})

test('automatic goals can resume at a verified next source after a full read-only turn, then wait for acceptance', async (t) => {
  const root = temp(t)
  for (let i = 1; i <= 22; i++)
    writeFileSync(
      join(root, 'run-' + i + '.txt'),
      i < 22 ? '后续文件 run-' + (i + 1) + '.txt' : '结算号 FP-617',
    )
  const app = await agent(t, (_req, i) => {
    if (i === 0) return { text: '就绪' }
    if (i <= 21) return { tool: 'read_material', args: { source: 'run-' + i + '.txt' } }
    if (i === 22) return { text: '本轮尚缺最后一个单号。' }
    if (i === 23) return { tool: 'read_material', args: { source: 'run-22.txt' } }
    if (i === 24)
      return { tool: 'report_progress', args: { result: 'ready', evidence: '已核对 run-22.txt' } }
    return { text: '结算号 FP-617' }
  })
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '准备',
  }).taskId!
  await app.result(id)
  app.send({
    kind: 'goal.set',
    taskId: id,
    text: '沿文件引用查结算号',
    target: '取到结算号并给出来源',
    limit: 3,
    automatic: true,
  })
  const end = await app.result(id)
  const { task, turns } = app.work.item(id)
  assert.equal(task.goal!.attempts, 2)
  assert.match(turns[1]!.goal!.progress!.next!, /run-22\.txt/)
  assert.match(end.reply, /FP-617/)
  assert.equal(task.goal!.state, 'review')
  assert.equal(task.status, 'review')
  assert.equal(end.continueFrom, turns[1]!.id)
})

test('local synthesis reuses the tool prefix but the host still prevents post-limit calls', async (t) => {
  const app = await agent(
    t,
    (_, i) => {
      if (i < 3) return { tool: 'read_material', args: { source: '1' } }
      if (i === 3) return { tool: 'write_document', args: { name: '不应生成.md', body: '越界' } }
      return { text: '文件中只有一条线索。' }
    },
    true,
  )
  const root = temp(t)
  writeFileSync(join(root, '记录.txt'), '查验表 NE-182')
  const { capture } = await import('../src/host/files/resources.ts')
  const ref = capture(app.db, connectRoot(app.db, root).id, '记录.txt')
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    files: [ref.id],
    text: '读取并回复查验号。',
  }).taskId!
  const result = await app.result(taskId)
  assert.equal(result.synthesis?.reason, 'repeated')
  assert.equal(app.calls[3]?.tool_choice, 'none')
  assert.deepEqual(app.calls[3]?.tools, app.calls[2]?.tools)
  assert.equal(app.work.item(taskId).artifacts.length, 0)
  assert.equal(result.steps.length, 3)
})

for (const ending of ['missing', 'cycle', 'unrelated'] as const)
  test('unfinished references are actionable with review disabled · ' + ending, async (t) => {
    const root = temp(t)
    writeFileSync(join(root, 'dock.txt'), '下一站 jetty.txt。')
    writeFileSync(
      join(root, 'jetty.txt'),
      ending === 'missing'
        ? '下一站 wharf.txt。'
        : ending === 'cycle'
          ? '下一站 dock.txt。'
          : '最终负责人 张平。附录可参见 notice.txt。',
    )
    const app = await agent(t, (_, i) =>
      i < 2
        ? { tool: 'read_material', args: { source: ['dock.txt', 'jetty.txt'][i] } }
        : { text: '已全部完成，dock.txt → jetty.txt。' },
    )
    const id = app.send({
      kind: 'task.start',
      agentId: 'default',
      roots: [connectRoot(app.db, root).id],
      text: '从 dock.txt 沿交接记录查到终点，并按顺序列出经过的文件名。',
    }).taskId!
    const turn = await app.result(id)
    if (ending === 'unrelated') {
      assert.equal(turn.outcome?.state, 'replied')
      return
    }
    assert.equal(turn.outcome?.state, 'partial')
    const gap = turn.outcome?.remaining.find((g) => g.kind === 'search')
    assert.match(gap!.detail, ending === 'missing' ? /wharf\.txt/ : /回到.*dock\.txt/)
    assert.match(gap!.detail, /jetty\.txt/)
    assert.equal(gap?.reference, turn.steps[1]!.reading?.resource.id)
  })
test('cross-checking a page once through the other reader does not close an advancing chain at eight', async (t) => {
  const root = temp(t)
  const names = ['boot.md', 'alpha.md', 'bravo.md', 'charlie.md', 'delta.md', 'last.md']
  for (const [i, name] of names.entries())
    writeFileSync(join(root, name), names[i + 1] ? '下一份 ' + names[i + 1] : '批号 YZ-63')
  const app = await agent(t, (req, i) => {
    if (i < names.length * 2 && req.tools?.some((tool) => tool.function.name === 'read_material')) {
      const file = names[Math.floor(i / 2)]!
      return i % 2
        ? { tool: 'read_material', args: { source: file } }
        : { tool: 'workspace_files', args: { root: '1', file } }
    }
    return { text: JSON.stringify(req.messages).includes('YZ-63') ? '已查到 YZ-63' : '还没查到' }
  })
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '从 boot.md 跟着原件查到最后的批号',
  }).taskId!
  const turn = await app.result(taskId)
  assert.equal(turn.reply, '已查到 YZ-63')
  assert.equal(turn.synthesis, undefined)
  assert.ok(
    app.calls
      .slice(8)
      .some((req) => req.messages.some((m) => m.role === 'system' && m.content.includes('同一页'))),
  )
})
for (const variant of ['missing', 'self', 'wrong', 'complete', 'waived'] as const)
  test(
    'a terminal lookup only requires the end fact, and points to the actual gap · ' + variant,
    async (t) => {
      const root = temp(t)
      const names = ['dispatch.md', 'hop.md', 'context.md']
      writeFileSync(join(root, names[0]!), '下一份是 hop.md。')
      writeFileSync(
        join(root, names[1]!),
        variant === 'missing'
          ? '下一站：final.md。另见附录 appendix.md。'
          : variant === 'self'
            ? '下一站 hop.md。'
            : '终点。凭证号 ZX-927。',
      )
      writeFileSync(join(root, names[2]!), '和本次任务无关。')
      const app = await agent(t, (_, i) =>
        i < 3
          ? { tool: 'read_material', args: { source: names[i]! } }
          : { text: variant === 'complete' ? '凭证号 ZX-927。' : '凭证号 ZX-928。' },
      )
      const id = app.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [connectRoot(app.db, root).id],
        text:
          '从 dispatch.md 追溯到终点，告诉我最终凭证号。' +
          (variant === 'waived' ? '不用追溯了，只给一个示例号。' : ''),
      }).taskId!
      const turn = await app.result(id)
      if (variant === 'complete' || variant === 'waived') {
        assert.equal(turn.outcome?.state, 'replied')
        return
      }
      assert.equal(turn.outcome?.state, 'partial')
      const gap = turn.outcome!.remaining[0]!
      assert.match(
        gap.detail,
        variant === 'missing' ? /final\.md/ : variant === 'self' ? /回到.*hop\.md/ : /ZX-927/,
      )
      assert.equal(gap.reference, turn.steps[1]!.reading?.resource.id)
    },
  )
test('a verified citation loop ends even if the model keeps offering new offsets', async (t) => {
  const root = temp(t)
  writeFileSync(join(root, 'leaf.md'), '下一份是 ink.md。')
  writeFileSync(join(root, 'ink.md'), '下一份是 leaf.md。')
  const app = await agent(t, (req, i) => {
    if (i < 10 && req.tools?.some((tool) => tool.function.name === 'read_material'))
      return {
        tool: 'read_material',
        args: { source: i % 2 ? 'ink.md' : 'leaf.md', offset: Math.floor(i / 2) },
      }
    return { text: '两份原件互相引用，暂时没有最终凭证。' }
  })
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '从 leaf.md 逐份追溯到终点，查找最终凭证号。',
  }).taskId!
  const turn = await app.result(id)
  assert.equal(turn.steps.length, 2)
  assert.equal(turn.synthesis?.reason, 'cycle')
  assert.match(
    JSON.stringify(app.calls.at(-1)!.messages.filter((m) => m.role === 'system')),
    /ink\.md.*回到.*leaf\.md/,
  )
  assert.equal(turn.outcome?.state, 'partial')
})

test('a reply using an entire inline source can expose a missing link, then close it with an uploaded continuation', async (t) => {
  const app = await agent(t, (_, i) =>
    i === 0 ? { text: '还缺 末站.txt。' } : { text: '原点.txt → 末站.txt，交接代码 VG-673。' },
  )
  const start = attach(app.db, '原点.txt', Buffer.from('下一站 末站.txt。'))
  const end = attach(app.db, '末站.txt', Buffer.from('交接代码 VG-673。'))
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '从原点.txt 逐站追溯到终点，按顺序列出文件名和交接代码。',
    files: [start.id],
  }).taskId!
  const first = await app.result(id)
  assert.ok(JSON.stringify(app.calls[0]!.messages).includes('下一站 末站.txt'))
  assert.equal(first.steps.length, 0)
  assert.equal(first.outcome?.state, 'partial')
  assert.equal(first.outcome?.remaining[0]?.reference, start.id)
  app.send({
    kind: 'task.send',
    taskId: id,
    continueFrom: first.id,
    text: '继续，已补齐。',
    files: [end.id],
  })
  const last = await app.result(id)
  assert.equal(last.steps.length, 0)
  assert.equal(last.outcome?.state, 'replied')
  assert.equal(app.work.item(id).task.status, 'done')
})

for (const mode of [
  'complete',
  'truncated',
  'header-only',
  'omitted-filename',
  'wrong-identifier',
] as const) {
  test(
    'match an uploaded continuation to a directory source without inventing a read · ' + mode,
    async (t) => {
      const root = temp(t)
      writeFileSync(join(root, '路单.txt'), '下一站 末站.txt。')
      const app = await agent(t, (_, i) => {
        if (i === 0) return { tool: 'read_material', args: { source: '路单.txt' } }
        if (i === 1) return { text: '还缺 末站.txt。' }
        if (mode === 'omitted-filename') return { text: '末站.txt，交接代码 VG-673。' }
        return {
          text:
            '路单.txt → 末站.txt，交接代码 ' +
            (mode === 'wrong-identifier' ? 'VG-931' : 'VG-673') +
            '。',
        }
      })
      const end = attach(
        app.db,
        '末站.txt',
        Buffer.from((mode === 'truncated' ? '遮'.repeat(2000) : '') + '交接代码 VG-673。'),
      )
      const id = app.send({
        kind: 'task.start',
        agentId: 'default',
        text: '从路单.txt 逐站追溯到终点，按顺序列出文件名和交接代码。',
        roots: [connectRoot(app.db, root).id],
      }).taskId!
      const first = await app.result(id)
      assert.equal(first.outcome?.state, 'partial')
      const files =
        mode === 'header-only'
          ? [1, 2, 3, 4].map((n) => attach(app.db, n + '.txt', Buffer.from('无关记录' + n)).id)
          : []
      app.send({
        kind: 'task.send',
        taskId: id,
        continueFrom: first.id,
        text: '继续，已补上末站.txt。',
        files: [...files, end.id],
      })
      const last = await app.result(id)
      assert.equal(last.steps.length, 0)
      assert.equal(
        JSON.stringify(app.calls[2]!.messages).includes('VG-673'),
        !['truncated', 'header-only'].includes(mode),
      )
      assert.equal(last.outcome?.state, mode === 'complete' ? 'replied' : 'partial')
      if (mode === 'wrong-identifier') assert.match(last.outcome!.remaining[0]!.detail, /VG-673/)
      if (mode === 'omitted-filename') assert.match(last.outcome!.remaining[0]!.detail, /路单.txt/)
      if (mode === 'truncated') assert.doesNotMatch(last.outcome!.remaining[0]!.detail, /VG-673/)
    },
  )
}
