import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { attach, connectRoot, readResource } from '../src/host/files/resources.ts'
import { temp, until } from './helpers.ts'
import { agent } from './fixtures/agent.ts'

test('an explicit reply limit is checked once without rerunning actions or interpreting quoted limits', async (t) => {
  const { calls, send, result } = await agent(t, (_, i) => ({
    text: i === 1 ? '可恢复，待核对。' : '我会从触发条件、执行进展、恢复前提和边界情况分别叙述。',
  }))
  const ask = async (text: string) =>
    result(send({ kind: 'task.start', agentId: 'default', text }).taskId!)
  const short = await ask('说说恢复情况，回答不超过 12 字。')
  assert.equal(short.reply, '可恢复，待核对。')
  assert.equal(short.status, 'done')
  assert.equal(calls.length, 2)
  assert.equal(calls[1]!.tools?.length ?? 0, 0)
  assert.match(calls[1]!.messages.at(-1)!.content, /上稿共 \d+ 字/)
  assert.match(calls[1]!.messages.at(-1)!.content, /12 字/)
  assert.equal((await ask('请解释“回答不超过 12 字”是什么意思。')).status, 'done')
  assert.equal(calls.length, 3)
  const tooLong = await ask('请给我一段12字以内的中文结论')
  assert.equal(tooLong.status, 'failed')
  assert.match(tooLong.error!, /超过.*12/)
  assert.equal(calls.length, 5)
})

test('when repeated lookups add no evidence, the model gets a bounded writing pass with verifiable source names', async (t) => {
  const { db, calls, send, result } = await agent(t, (request, i) => {
    if (i < 8 && request.tools?.some((v) => v.function.name === 'read_material'))
      return { tool: 'read_material', args: { source: '1', query: 'start' } }
    return { text: '启动请求只提交一次，见 worker.ts。' }
  })
  const file = attach(db, 'worker.ts', Buffer.from('const start = once(dispatch)'))
  const first = send({
    kind: 'task.start',
    agentId: 'default',
    text: '查明启动时会提交几次请求',
    files: [file.id],
  })
  const taskId = first.taskId!
  const turn = await result(taskId)
  assert.equal(turn.status, 'done')
  assert.equal(turn.steps.length, 3)
  assert.equal(turn.synthesis?.reason, 'repeated')
  assert.equal(calls.length, 4)
  assert.match(JSON.stringify(calls[3]!.messages.at(-1)), /worker\.ts/)
  assert.ok(!calls[3]!.tools?.length)
  send({ kind: 'task.send', taskId, text: '重新打开原件看看' })
  await until(() => calls.length >= 5)
  assert.ok(calls[4]!.tools?.some((v) => v.function.name === 'read_material'))
  await result(taskId)
})

test('only the shortening pass gets a compact draft, the subsequent conversation keeps the original source', async (t) => {
  const { db, send, result, calls } = await agent(t, (_, i) => {
    if (!i) return { tool: 'read_material', args: { source: '1' } }
    return {
      text: i === 1 ? '重启之后不会立刻启动，把积压的记录依次发送后就会恢复正常。' : '先发送积压记录。',
    }
  })
  const file = attach(db, 'runbook.txt', Buffer.from('SKIP_COPIED_CONTENT: flush first'))
  const text = '说明启动顺序，回答最多15字'
  const job = send({ kind: 'task.start', agentId: 'default', text, files: [file.id] })
  assert.equal((await result(job.taskId!)).status, 'done')
  const compact = JSON.stringify(calls[2]!.messages)
  assert.equal(calls[2]!.messages[0]?.role, 'system')
  assert.doesNotMatch(compact, /SKIP_COPIED_CONTENT|tool_call_id/)
  assert.match(compact, /runbook.txt/)
  assert.match(compact, /说明启动顺序/)
  assert.match(compact, /重启之后不会立刻启动/)
  send({ kind: 'task.send', taskId: job.taskId!, text: '刚才的标识符是什么？' })
  await result(job.taskId!)
  assert.match(JSON.stringify(calls[3]!.messages), /SKIP_COPIED_CONTENT/)
})

test('a listed path and a tool search refer to the same captured bytes and exact positions', async (t) => {
  const folder = temp(t)
  const path = 'agent/retry.ts'
  const body = '// setup\n'.repeat(210) + 'const maxAttempts = 5'
  mkdirSync(join(folder, 'agent'))
  writeFileSync(join(folder, path), body)
  const { db, send, calls, result } = await agent(t, (_, i) => {
    if (!i) return { tool: 'workspace_files', args: { root: '1', path: 'agent' } }
    if (i === 1) return { tool: 'read_material', args: { source: path } }
    if (i === 2)
      return { tool: 'workspace_files', args: { root: '1', file: path, search: 'maxAttempts' } }
    if (i === 3) return { tool: 'read_material', args: { source: '../outsider.ts' } }
    return { text: 'retry.ts 中 maxAttempts 为 5。' }
  })
  const root = connectRoot(db, folder)
  const { taskId } = send({
    kind: 'task.start',
    agentId: 'default',
    text: '检查源码里的重试上限',
    roots: [root.id],
  })
  const turn = await result(taskId!)
  assert.equal(turn.status, 'done')
  assert.match(calls[2]!.messages.at(-1)!.content, /maxAttempts = 5/)
  assert.match(calls[3]!.messages.findLast((m) => m.role === 'tool')!.content, /共 1 处匹配/)
  const [list, open, match, escaped] = turn.steps
  assert.equal(list?.reading, undefined)
  assert.equal(open?.reading?.resource.path, path)
  assert.equal(match?.reading?.resource.id, open!.reading!.resource.id)
  assert.equal(match?.reading?.point.query, 'maxAttempts')
  assert.equal(match?.reading?.point.offset, body.indexOf('maxAttempts'))
  assert.equal(escaped?.status, 'error')
  writeFileSync(join(folder, path), 'changed')
  assert.equal(readResource(db, match!.reading!.resource).toString(), body)
})

test('shortening reserves space for explicitly requested original paths, without citing a failed lookup', async (t) => {
  const folder = temp(t)
  mkdirSync(join(folder, 'autostart'))
  writeFileSync(join(folder, 'autostart/main.ts'), 'if(offline) await untilOnline()')
  const { db, send, calls, result } = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'read_material', args: { source: 'autostart/main.ts' } }
    if (i === 1) return { tool: 'read_material', args: { source: 'missing.ts' } }
    if (i === 2) return { text: '应用离线时需要等待恢复网络正常后才会继续运行。'.repeat(5) }
    return { text: '离线时等待网络恢复。' }
  })
  const root = connectRoot(db, folder)
  const job = send({
    kind: 'task.start',
    text: '何时恢复？回答最多 60 字，列出相对路径。',
    agentId: 'default',
    roots: [root.id],
  })
  const turn = await result(job.taskId!)
  assert.equal(turn.status, 'done', turn.error)
  assert.match(calls[3]!.messages.at(-1)!.content, /自动附上/)
  assert.match(turn.reply, /离线时等待网络恢复。/)
  assert.match(turn.reply, /autostart\/main\.ts/)
  assert.doesNotMatch(turn.reply, /missing\.ts/)
  assert.ok(turn.reply.length <= 60)
})

test('short references expand only to unique paths that were actually read', async (t) => {
  const root = temp(t)
  for (const name of ['alpha', 'beta']) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'main.ts'), 'one')
  }
  writeFileSync(join(root, 'alpha', 'run.ts'), 'two')
  const files = ['alpha/main.ts', 'beta/main.ts', 'alpha/run.ts']
  const { db, send, result } = await agent(t, (_, i) =>
    i < files.length
      ? { tool: 'read_material', args: { source: files[i] } }
      : { text: '见 `run.ts` 与 `main.ts`。' },
  )
  const job = send({
    kind: 'task.start',
    text: '列出相对路径，回答至多 160 字。',
    agentId: 'default',
    roots: [connectRoot(db, root).id],
  })
  const turn = await result(job.taskId!)
  assert.equal(turn.status, 'done')
  assert.match(turn.reply, /见 `alpha\/run\.ts` 与 `main\.ts`/)
  for (const name of files) assert.equal(turn.reply.split(name).length, 2)
})

test('a root number is expanded only when the selected directory matches the captured file', async (t) => {
  const roots = [temp(t), temp(t)]
  for (const root of roots) writeFileSync(join(root, 'main.ts'), 'from ' + root)
  const { db, send, result } = await agent(t, (_, i) =>
    i % 2 === 0
      ? { tool: 'workspace_files', args: { root: '2', file: 'main.ts' } }
      : { text: i === 1 ? '依据 `1/main.ts`。' : '依据 `2/main.ts`。' },
  )
  const ids = roots.map((root) => connectRoot(db, root).id)
  const run = async () =>
    result(
      send({
        kind: 'task.start',
        text: '列出相对路径，回答至多 160 字。',
        agentId: 'default',
        roots: ids,
      }).taskId!,
    )
  const mismatch = await run()
  assert.match(mismatch.reply, /依据 `1\/main\.ts`/)
  assert.match(mismatch.reply, /查阅文件 `main\.ts`/)
  assert.equal((await run()).reply, '依据 `main.ts`。')
})

test('a user can end research from another device and a stale provider cannot dispatch a write', async (t) => {
  const gate = Promise.withResolvers<void>()
  const { calls, send, db, work, result } = await agent(t, (_, i) => {
    if (!i) return { tool: 'read_material', args: { source: '1' } }
    if (i === 1) return { text: '我正要继续查找。', hold: gate.promise }
    if (i === 2) return { tool: 'write_document', args: { name: '不应创建.md', body: '过时指令' } }
    return { text: '仅依据已读的日志，无法确认外部执行结果。' }
  })
  t.after(() => gate.resolve())
  const file = attach(db, 'dispatch.log', Buffer.from('job:6710 sent'))
  const { taskId, turnId } = send({
    kind: 'task.start',
    agentId: 'default',
    text: '查明是否已完成',
    files: [file.id],
  })
  await until(() => calls.length === 2)
  send({
    kind: 'run.revise',
    taskId: taskId!,
    turnId: turnId!,
    attempt: 1,
    revision: 0,
    text: '',
    finishReading: true,
  })
  gate.resolve()
  const turn = await result(taskId!)
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.correction?.state, 'applied')
  assert.equal(turn.synthesis?.reason, 'requested')
  assert.match(turn.reply, /无法确认/)
  assert.ok(!calls[2]!.tools?.length)
  assert.equal(work.item(taskId!).artifacts.length, 0)
})

test('a natural-language request to create a file can still write after repetitive searches', async (t) => {
  const { send, db, work, result, calls } = await agent(t, (_, i) => {
    if (i < 3) return { tool: 'read_material', args: { source: '1' } }
    if (i === 3) return { tool: 'write_document', args: { name: 'go-live.md', body: '周五可以发布。' } }
    return { text: '已写入上线说明。' }
  })
  const file = attach(db, 'milestones.md', Buffer.from('Release: Friday'))
  const taskId = send({
    kind: 'task.start',
    agentId: 'default',
    text: '查到日期后写一份上线说明，保存为 go-live.md',
    files: [file.id],
  }).taskId!
  const turn = await result(taskId)
  assert.equal(turn.status, 'done')
  assert.ok(calls[3]!.tools?.some((t) => t.function.name === 'write_document'))
  assert.equal(work.item(taskId).artifacts[0]?.name, 'go-live.md')
})

test('mixed tool loops leave space to report partial work before Pi runs out of turns', async (t) => {
  const { send, db, result, calls } = await agent(t, (req, i) => {
    if (!req.tools?.length) return { text: '尚缺第二份原件，已保留本轮笔记。' }
    if (i % 2 === 0) return { tool: 'read_material', args: { source: '1' } }
    return { tool: 'write_document', args: { name: 'draft-' + i + '.md', body: '暂存第' + i + '步' } }
  })
  const file = attach(db, 'partial.txt', Buffer.from('draft'))
  const taskId = send({
    kind: 'task.start',
    agentId: 'default',
    text: '对照两份原件，随时保存记录。',
    files: [file.id],
  }).taskId!
  const turn = await result(taskId)
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.synthesis?.reason, 'rounds')
  assert.ok(calls.length < 24)
  assert.match(turn.reply, /尚缺/)
})

test('the reading budget preserves distinct pages, an explicit deliverable and an empty final caption', async (t) => {
  const { db, send, result, calls, work } = await agent(t, (_, i) => {
    if (i < 8) return { tool: 'read_material', args: { source: String(i + 1) } }
    if (i === 8)
      return { tool: 'write_document', args: { name: '运行记录.md', body: '八条变更均已列入记录。' } }
    return { text: '' }
  })
  const files = Array.from(
    { length: 8 },
    (_, i) => attach(db, 'trace-' + i + '.ts', Buffer.from('value = ' + i)).id,
  )
  const { taskId } = send({
    kind: 'task.start',
    agentId: 'default',
    text: '核对各段变更，形成文档',
    files,
    required: 'document',
  })
  const turn = await result(taskId!)
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.verified?.name, '运行记录.md')
  assert.equal(turn.synthesis?.reason, 'budget')
  assert.equal(turn.answerRepair, undefined)
  assert.ok(calls.slice(0, 8).every((c) => c.tools?.some((v) => v.function.name === 'read_material')))
  assert.ok(!calls[8]!.tools?.some((v) => v.function.name === 'read_material'))
  assert.ok(calls[8]!.tools?.some((v) => v.function.name === 'write_document'))
  assert.equal(work.item(taskId!).artifacts.length, 1)
  assert.equal(calls.length, 10)
})

test('a natural-language document request can finish silently with a verified new file', async (t) => {
  const { send, result, calls } = await agent(t, (_, i) =>
    i === 0
      ? { tool: 'write_document', args: { name: '部署指引.md', body: '先确认服务就绪，再切换流量。' } }
      : { text: '' },
  )
  const taskId = send({
    kind: 'task.start',
    agentId: 'default',
    text: '请把部署指引保存为 Markdown 文档。',
  }).taskId!
  const turn = await result(taskId)
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.verified?.name, '部署指引.md')
  assert.equal(calls.length, 2)
  send({ kind: 'task.send', taskId, text: '再写一份回滚方案并保存为文档' })
  const second = await result(taskId)
  assert.equal(second.status, 'failed')
  assert.equal(second.verified, undefined)
})

test('a saved note cannot take the place of a requested answer', async (t) => {
  const { send, result, calls } = await agent(t, (_, i) =>
    i === 0 ? { tool: 'write_document', args: { name: '笔记.md', body: '暂存数据。' } } : { text: '' },
  )
  const taskId = send({
    kind: 'task.start',
    agentId: 'default',
    text: '请整理文档，回答不超过 40 字。',
  }).taskId!
  const turn = await result(taskId)
  assert.equal(turn.status, 'failed')
  assert.equal(turn.verified, undefined)
  assert.equal(calls.length, 3)
})

test('a clipped answer can be completed after reopen without replaying work or duplicating user input', async (t) => {
  const { calls, result, send, work, restart } = await agent(t, (_, i) => {
    if (!i)
      return { tool: 'write_document', args: { name: '变更记录.md', body: '已将延期原因列入草案' } }
    if (i === 1) return { text: '关键变化有', finish: 'length' }
    if (i === 2) return { text: '   ' }
    return { text: '本次增加了延期原因，待确认最终日期。' }
  })
  const text = '写下延期原因并说明变化'
  const start = send({ kind: 'task.start', agentId: 'default', text })
  const taskId = start.taskId!
  const partial = await result(taskId)
  assert.equal(partial.status, 'failed')
  assert.equal(partial.reply, '关键变化有')
  assert.ok(calls[1]!.tools?.length)
  assert.ok(!calls[2]!.tools?.length)
  await restart()
  send({ kind: 'run.retry', taskId, turnId: partial.id, attempt: 1 })
  const final = await result(taskId)
  assert.equal(final.status, 'done')
  assert.equal(final.reply, '本次增加了延期原因，待确认最终日期。')
  assert.equal(work.item(taskId).artifacts[0]!.editions.length, 1)
  assert.ok(!calls[3]!.tools?.length)
  assert.equal(calls[3]!.messages.filter((m) => m.content === text).length, 1)
  assert.ok(calls[3]!.messages.some((m) => m.role === 'tool'))
})
