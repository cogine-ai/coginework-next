import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { evidence } from '../src/host/runtime/evidence.ts'
import { agent } from './fixtures/agent.ts'
import { canRead } from '../src/host/files/artifacts.ts'
import { attach, connectRoot } from '../src/host/files/resources.ts'
import { temp, until } from './helpers.ts'
const assign = {
  tool: 'delegate_research',
  args: { tasks: [{ question: '请查左岸闸口' }, { question: '请查右岸闸口' }] },
}
test('two independent readers, a question answered from the parent and an exact restart join', async (t) => {
  const root = temp(t)
  writeFileSync(join(root, '左岸.txt'), '水位 DL-802')
  writeFileSync(join(root, '右岸.txt'), '水位 TT-183')
  const a = await agent(t, (req, i) => {
    if (!i) return assign
    const input = JSON.stringify(req.messages)
    if (req.tools?.some((t) => t.function.name === 'delegate_research'))
      return {
        text: input.includes('DL-802') && input.includes('TT-183') ? '汇总 DL-802 与 TT-183' : '缺失',
      }
    if (input.includes('左岸闸口')) {
      if (!input.includes('采信新数'))
        return { tool: 'ask_user', args: { question: '要采用哪一组水位？' } }
      if (!input.includes('DL-802')) return { tool: 'read_material', args: { source: '左岸.txt' } }
      return { text: '左岸 DL-802' }
    }
    if (!input.includes('TT-183')) return { tool: 'read_material', args: { source: '右岸.txt' } }
    return { text: '右岸 TT-183' }
  })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, root).id],
    text: '请分给两位助手并行查证水位，我要两个结果',
  }).taskId!
  const item = () => a.work.item(taskId)
  await until(() => item().task.status !== 'running')
  assert.equal(item().task.status, 'waiting')
  const current = () => item().turns[0]!
  const row = current()
  assert.equal(row.delegations?.length, 2)
  await until(() => current().delegations?.some((d) => d.state === 'done'))
  const ids = row.delegations!.map((r) => r.taskId)
  assert.ok(ids.every((id) => a.work.item(id).task.roots.length === 1))
  assert.equal(new Set(ids).size, 2)
  const question = row.requests[0]!
  assert.match(question.title, /采用哪一组水位/)
  await a.restart()
  assert.equal(current().requests.length, 1)
  assert.equal(item().task.status, 'waiting')
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: row.id,
    requestId: question.id,
    revision: question.revision,
    answer: '采信新数',
  })
  const done = await a.result(taskId)
  assert.equal(done.reply, '汇总 DL-802 与 TT-183')
  assert.ok(a.calls.at(-1)!.tools?.some((t) => t.function.name === 'compare_lists'))
  assert.deepEqual(
    done.delegations!.map((d) => d.state),
    ['done', 'done'],
  )
  assert.deepEqual(
    done.delegations!.flatMap((d) => d.sources.map((s) => s.name)),
    ['左岸.txt', '右岸.txt'],
  )
  assert.deepEqual(
    done.delegations!.map((d) => d.taskId),
    ids,
  )
  assert.equal(a.db.list('tasks', '').length, 3)
  assert.equal(
    a.calls.filter((r) => r.tools?.some((t) => t.function.name === 'delegate_research')).length,
    2,
  )
  for (const req of a.calls.slice(1, -1)) {
    assert.ok(req.tools?.some((t) => t.function.name === 'read_material'))
    assert.ok(
      !req.tools?.some((t) =>
        ['write_document', 'delegate_research', 'save_method'].includes(t.function.name),
      ),
    )
  }
})
test('a parent stop retires waiting children and never sends more work', async (t) => {
  const a = await agent(t, (_, i) =>
    i ? { tool: 'ask_user', args: { question: '补充资料？' } } : assign,
  )
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '让两位助手分头核查',
  })
  const item = () => a.work.item(taskId!)
  await until(() => item().task.status !== 'running')
  assert.equal(item().task.status, 'waiting')
  a.send({ kind: 'run.stop', taskId: taskId!, turnId: turnId! })
  await until(() => !a.work.active().length)
  assert.equal(a.db.list('tasks', '').length, 3)
  assert.equal(a.db.list('tasks', "AND state='stopped'").length, 3)
  const n = a.calls.length
  await a.restart()
  assert.equal(a.calls.length, n)
})

test('a named relative file is captured by the reader without a redundant parent lookup', async (t) => {
  const root = temp(t)
  writeFileSync(join(root, '实验组.txt'), '风量 752')
  const a = await agent(t, (req, i) =>
    !i
      ? {
          tool: 'delegate_research',
          args: { tasks: [{ question: '查看风量', sources: ['实验组.txt'] }] },
        }
      : { text: JSON.stringify(req.messages).includes('752') ? '风量 752' : '未找到' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, root).id],
    text: '请另一个助手独立查证实验组数据',
  }).taskId!
  const parent = await a.result(taskId)
  assert.equal(parent.delegations?.[0]?.sources[0]?.path, '实验组.txt')
  assert.deepEqual(a.work.item(parent.delegations![0]!.taskId).task.roots, [])
  assert.ok(
    !a.calls[1]?.tools?.some((t) => ['search_workspace', 'workspace_files'].includes(t.function.name)),
  )
  assert.equal(parent.reply, '风量 752')
  assert.match(a.calls.at(-1)!.messages.at(-1)!.content, /"snapshot":"风量 752"/)
  assert.equal(parent.steps.length, 1)
})
test('retry replaces the old delegation budget and does not revive an old question', async (t) => {
  const split = {
    tool: 'delegate_research',
    args: { tasks: ['甲', '乙', '丙'].map((name) => ({ question: '核查仓库' + name })) },
  }
  let retry = false
  let parentCalls = 0
  const a = await agent(t, (req) => {
    if (req.tools?.some((t) => t.function.name === 'delegate_research')) {
      return parentCalls++ < 1 ? split : { text: '本次核查结束' }
    }
    return retry ? { text: '本次已核对' } : { tool: 'ask_user', args: { question: '采用哪一批？' } }
  })
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '分头核查三间仓库',
  })
  const item = () => a.work.item(taskId!)
  await until(() => item().task.status === 'waiting')
  a.send({ kind: 'run.stop', taskId: taskId!, turnId: turnId! })
  await until(() => !a.work.active().length)
  const old = item().turns[0]!.delegations!.map((d) => d.turnId)
  assert.equal(old.length, 3)
  retry = true
  parentCalls = 0
  a.send({ kind: 'run.retry', taskId: taskId!, turnId: turnId! })
  const result = await a.result(taskId!)
  const current = result.delegations!.filter((d) => d.attempt === result.attempt)
  assert.equal(current.length, 3)
  assert.ok(current.every((d) => d.state === 'done' && !old.includes(d.turnId)))
  assert.equal(result.requests.filter((q) => !q.answer).length, 0)
  assert.equal(a.db.list('tasks', "AND state='stopped'").length, 3)
})
test('an explicit refusal takes precedence over a delegation keyword', async (t) => {
  const a = await agent(t, () => ({ text: '我会独自核对。' }))
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请帮我核对，不要委派其他助手。',
  }).taskId!
  await a.result(id)
  assert.ok(!a.calls[0]!.tools?.some((t) => t.function.name === 'delegate_research'))
  assert.doesNotMatch(
    JSON.stringify(a.calls[0]!.messages.filter((m) => m.role === 'system')),
    /使用 delegate_research/,
  )
})
test('a correction sent to a reader stays in this turn, even after branching', async (t) => {
  const gate = Promise.withResolvers<void>()
  t.after(() => gate.resolve())
  const a = await agent(t, (_req, i) => {
    if (!i) return { text: '请稍等。', hold: gate.promise }
    if (i === 1)
      return {
        tool: 'delegate_research',
        args: { tasks: [{ question: '读本轮临时材料', sources: ['1'] }] },
      }
    return { text: '记录号 FV-931。' }
  })
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '委派助手核对登记。',
  })
  const extra = attach(a.db, '值班交接.md', Buffer.from('登记号 FV-931。'))
  await until(() => a.calls.length === 1)
  a.send({
    kind: 'run.revise',
    taskId: taskId!,
    turnId: turnId!,
    attempt: 1,
    revision: 0,
    files: [extra.id],
    text: '补发这份临时记录，按原要求查证。',
  })
  gate.resolve()
  const result = await a.result(taskId!)
  assert.equal(result.delegations?.[0]?.sources[0]?.id, extra.id)
  assert.equal(canRead(a.db, taskId!, extra.id), false)
  const copy = a.send({ kind: 'task.branch', taskId: taskId!, mode: 'fork' }).taskId!
  assert.equal(canRead(a.db, copy, extra.id), false)
})
test('cancelling a delegation in flight retires the reader and ignores another stale assignment', async (t) => {
  const gate = Promise.withResolvers<void>()
  t.after(() => gate.resolve())
  let passes = 0
  const a = await agent(t, (req) => {
    if (req.tools?.some((tool) => tool.function.name === 'delegate_research')) {
      if (passes++ < 2)
        return { tool: 'delegate_research', args: { tasks: [{ question: '检查来料批号' }] } }
      return { text: '已收回查证。' }
    }
    return { text: '请等待。', hold: gate.promise }
  })
  const { taskId, turnId } = a.send({ kind: 'task.start', agentId: 'default', text: '委派助手查批号' })
  await until(() => a.calls.length === 2)
  a.send({
    kind: 'run.revise',
    taskId: taskId!,
    turnId: turnId!,
    attempt: 1,
    revision: 0,
    text: '取消委派，改由你独自处理。',
  })
  gate.resolve()
  const turn = await a.result(taskId!)
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.correction?.state, 'applied')
  assert.equal(turn.delegations?.length, 1)
  assert.equal(turn.delegations?.[0]?.state, 'stopped')
  assert.equal(a.db.list('tasks', '').length, 2)
  assert.ok(!turn.outcome?.remaining.some((r) => r.kind === 'delegation'))
})

test('a reader hands back late citations, a continuation and every source to the reviewer', async (t) => {
  const root = temp(t)
  for (let i = 1; i <= 18; i++)
    writeFileSync(join(root, '回单' + i + '.txt'), '编号 R' + i + ' 复点通过。')
  const a = await agent(t, (_, i) => {
    if (!i)
      return { tool: 'delegate_research', args: { tasks: [{ question: '独立核对最近一批回单' }] } }
    if (i <= 18) return { tool: 'read_material', args: { source: '回单' + i + '.txt' } }
    if (i === 19) return { text: '回单18.txt 是最后签收的。' + '资料'.repeat(2050) + '尾注是 B02。' }
    if (i === 20) return { tool: 'research_page', args: { reader: 1, page: 2 } }
    if (i === 21) return { text: '最后签收的回单是 R18，复点通过。' }
    return {
      text: JSON.stringify({
        verdict: 'passed',
        reason: '与原件相符',
        source: 'S1',
        quote: '编号 R18 复点通过',
      }),
    }
  })
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请委派独立查证这批回单',
    roots: [connectRoot(a.db, root).id],
    review: true,
  }).taskId!
  const turn = await a.result(id)
  const row = turn.delegations?.[0]!
  assert.equal(row.sources.length, 18, row.result?.slice(0, 30))
  for (const r of row.sources) assert.ok(canRead(a.db, id, r.id))
  assert.ok(a.calls[20]?.tools?.some((x) => x.function.name === 'research_page'))
  const first = a.calls[20]!.messages.at(-1)!.content
  assert.match(first, /回单18\.txt/)
  assert.match(first, /"nextPage":2/)
  assert.match(first, /"totalSources":18/)
  assert.match(first, /"snapshot":"编号 R18 复点通过。"/)
  const next = a.calls[21]!.messages.at(-1)!.content
  assert.match(next, /尾注是 B02/)
  assert.match(next, /回单17\.txt/)
  assert.equal(turn.review?.coverage?.sources.length, 18)
  assert.equal(turn.review?.evidence?.name, '回单18.txt')
  assert.equal(turn.review?.status, 'passed')
})
test('a new read after a delegation supersedes the snapshot handed to the parent', async (t) => {
  const root = temp(t)
  const file = join(root, '码头.txt')
  writeFileSync(file, '原定靠泊东侧')
  const a = await agent(t, (_, i) => {
    if (!i)
      return {
        tool: 'delegate_research',
        args: { tasks: [{ question: '查靠泊处', sources: ['码头.txt'] }] },
      }
    if (i === 1) return { text: '原定靠泊东侧，见码头.txt。' }
    if (i === 2) {
      writeFileSync(file, '改为靠泊西侧')
      return { tool: 'workspace_files', args: { root: '1', file: '码头.txt' } }
    }
    if (i === 3) return { text: '靠泊西侧。' }
    return {
      text: JSON.stringify({
        verdict: 'passed',
        reason: '已更新',
        source: 'S1',
        quote: '改为靠泊西侧',
      }),
    }
  })
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '先委派查证，再查最新靠泊安排',
    roots: [connectRoot(a.db, root).id],
    review: true,
  }).taskId!
  const turn = await a.result(id)
  assert.equal(turn.review?.status, 'passed', turn.review?.reason)
  assert.equal(turn.review?.evidence?.resourceId, turn.steps.at(-1)?.reading?.resource.id)
  assert.deepEqual(turn.review?.coverage?.superseded, [turn.delegations![0]!.sources[0]!.id])
  assert.doesNotMatch(a.calls.at(-1)!.messages.at(-1)!.content, /原定靠泊东侧/)
})

test('the review budget retains cited originals and is honest about omitted files', async (t) => {
  const a = await agent(t, () => ({ text: '查证结束' }))
  const id = a.send({ kind: 'task.start', agentId: 'default', text: '资料回查' }).taskId!
  const turn = await a.result(id)
  const files = Array.from({ length: 37 }, (_, i) =>
    attach(a.db, '计量' + i + '.md', Buffer.from('数据' + i)),
  )
  const late = files.at(-1)!
  const result = evidence(a.db, {
    ...turn,
    delegations: [
      {
        group: 'lookup',
        taskId: 'child',
        turnId: 'child-turn',
        assistant: '辅助查证',
        question: '结果',
        state: 'done',
        revision: turn.revision,
        attempt: turn.attempt,
        sources: files,
        cited: [late.id],
        sourceCount: files.length,
      },
    ],
  })
  assert.equal(result.coverage.limited, true)
  assert.equal(result.coverage.omitted, 5)
  assert.equal(result.materials.size, 32)
  assert.equal(result.materials.get(late.id)?.id, late.id)
})

test('late references to a full path do not promote suffix matches or an identically named file in another folder', async (t) => {
  const { mkdirSync } = await import('node:fs')
  const root = temp(t)
  const paths = ['A/摘要.md', 'B/摘要.md', '3.md', '13.md']
  for (const dir of ['A', 'B']) mkdirSync(join(root, dir))
  for (const file of paths) writeFileSync(join(root, file), '结论是 ' + file)
  const a = await agent(t, (_, i) => {
    if (!i)
      return {
        tool: 'delegate_research',
        args: { tasks: [{ question: '核对四份材料。', sources: paths }] },
      }
    if (i === 1) return { text: '见「B/摘要.md」和 13.md，二者都已查阅。' }
    return { text: '收到了两条引用。' }
  })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请委派核对四份资料。',
    roots: [connectRoot(a.db, root).id],
  }).taskId!
  const turn = await a.result(taskId)
  const d = turn.delegations![0]!
  assert.deepEqual(
    d.cited?.map((id) => a.db.require('resources', id).path),
    ['B/摘要.md', '13.md'],
  )
  assert.deepEqual(
    d.sources.slice(0, 2).map((f) => f.path),
    ['B/摘要.md', '13.md'],
  )
})
