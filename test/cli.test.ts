import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { createModels } from '@earendil-works/pi-ai/models'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { startHost } from '../src/host/server.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { temp, until } from './helpers.ts'
import { Client as Local } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import { chatService, connection } from './fixtures/chat-service.ts'
import { readFileSync, writeFileSync } from 'node:fs'

test('CLI and MCP can request an independent check and read the same source on a follow-up', async (t) => {
  const folder = temp(t)
  const source = resolve(folder, 'deploy.log')
  const quote = 'retry queue is disabled'
  writeFileSync(source, quote)
  const provider = await chatService((_, i) => {
    if (i === 2) return { tool: 'read_material', args: { source: 'deploy.log' } }
    if (i === 1 || i === 4)
      return {
        text: JSON.stringify({ verdict: 'passed', reason: '日志确认已禁用', source: 'S1', quote }),
      }
    return { text: '重试队列已禁用。' }
  })
  const host = await startHost({ root: folder, port: 0, modelEnv: { CW_OLLAMA: '0' } })
  const main = resolve('src/host/main.ts')
  const mcp = new Client({ name: 'reader', version: '1' })
  t.after(async () => {
    await mcp.close()
    await host.close()
    await provider.close()
  })
  const local = new Local(host.url, host.secret)
  await local.changeModels(connection(provider.baseUrl))
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [main, '--home', folder, 'send', '查日志，队列可以重试吗', '--review', '--wait', '--file', source],
    { timeout: 12000 },
  )
  const item = JSON.parse(stdout)
  assert.equal(item.turns[0].review.status, 'passed')
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [main, '--home', folder, 'mcp', '--workspace'],
    }),
  )
  for (const tool of (await mcp.listTools()).tools.filter((t) =>
    ['start_task', 'send_message'].includes(t.name),
  ))
    assert.ok(tool.inputSchema.properties?.review)
  const taskId = item.task.id
  const response = await mcp.callTool({
    name: 'send_message',
    arguments: { taskId, requestId: 'reviewFollowUp', text: '回看刚才的原件确认一下', review: true },
  })
  assert.ok(!response.isError)
  await until(async () => !(await local.item(taskId)).task.active)
  const page = await mcp.callTool({ name: 'get_task', arguments: { taskId } })
  const turns = JSON.parse((page.content as { text: string }[])[0]!.text).turns
  assert.equal(turns.length, 2)
  assert.equal(turns[1].review.status, 'passed', turns[1].review.reason)
  assert.equal(turns[1].review.evidence.resourceId, turns[0].review.evidence.resourceId)
})

test('CLI, standalone stdio MCP server, and local host share one task and exact artifacts', async (t) => {
  const folder = temp(t)
  const host = await startHost({ root: folder, port: 0, catalog: catalogFor(createModels()) })
  const main = resolve('src/host/main.ts')
  const mcp = new Client({ name: 'test', version: '1' })
  const cli = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [main, '--home', folder, ...args], {
      timeout: 12000,
    })
    return JSON.parse(stdout)
  }
  async function tool(name: string, args: Record<string, unknown>) {
    const response = await mcp.callTool({ name, arguments: args })
    const text = (response.content as { text: string }[])[0]!.text
    assert.ok(!response.isError, text)
    return JSON.parse(text)
  }
  try {
    const item = await cli(
      'send',
      '/表格 华东',
      '--require',
      'workbook',
      '--file',
      'examples/materials/orders.csv',
      '--wait',
    )
    const taskId = item.task.id
    assert.equal(item.turns[0].verified.hash, item.artifacts[0].editions[0].resource.hash)
    await mcp.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [main, '--home', folder, 'mcp', '--workspace'],
      }),
    )
    const list = await mcp.listTools()
    assert.ok(list.tools.some((t) => t.name === 'read_artifact'))
    assert.equal((await tool('get_task', { taskId })).turns[0].reply, item.turns[0].reply)
    const preview = await tool('read_artifact', {
      taskId,
      artifactId: item.artifacts[0].id,
      version: 1,
    })
    assert.equal(preview.rows[8][5], '2350')
    const msg = {
      taskId,
      required: 'document',
      text: '/笔记 复核\n已完成报表',
      requestId: 'mcp-retry-abc',
    }
    const first = await tool('send_message', msg)
    assert.deepEqual(await tool('send_message', msg), first)
    const updated = await cli('wait', taskId)
    assert.equal(updated.turns.length, 2)
    assert.equal(updated.turns[1].verified.version, 1)
    assert.equal(updated.artifacts.length, 2)
    const trace = await cli('trace', taskId, updated.turns[1].id)
    assert.equal(trace.status, 'done')
    assert.equal(trace.events.filter((e: { kind: string }) => e.kind === 'command').length, 1)
    assert.equal(trace.events.find((e: { kind: string }) => e.kind === 'received').via, 'mcp')
    assert.doesNotMatch(JSON.stringify(trace), /已完成报表|复核|mcp-retry-abc/)
    assert.equal((await tool('list_tasks', { query: '复核' })).tasks[0].id, taskId)
  } finally {
    await mcp.close()
    await host.close()
  }
})

test('a CLI wait or replay locates the exact completed turn beyond the latest page', async (t) => {
  const folder = temp(t)
  const host = await startHost({ root: folder, port: 0, catalog: catalogFor(createModels()) })
  t.after(() => host.close())
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      resolve('src/host/main.ts'),
      '--home',
      folder,
      ...args,
    ])
    return JSON.parse(stdout)
  }
  const args = [
    'send',
    '/笔记 首次\n精确的原件',
    '--require',
    'document',
    '--request-id',
    'cli-retry-00001',
    '--wait',
  ]
  const original = await run(...args)
  const taskId = original.task.id
  const turnId = original.turns[0].id
  const local = new Local(host.url, host.secret)
  const home = await local.home()
  for (let i = 0; i < 26; i++) {
    const { turnId: next } = await local.dispatch(
      envelope(home, { kind: 'task.send', taskId, text: '/笔记 新内容' + i }),
    )
    await until(async () => (await local.original(taskId, next!)).turn.status === 'done')
  }
  assert.ok(!(await local.item(taskId)).turns.some((t) => t.id === turnId))
  for (const result of [await run('wait', taskId, '--turn', turnId), await run(...args)]) {
    assert.deepEqual(result.turns, [original.turns[0]])
    assert.deepEqual(result.artifacts, original.artifacts)
    assert.equal(result.before, undefined)
  }
  await assert.rejects(run('wait', taskId, '--turn', 'not_a_real_turn'))
  await assert.rejects(run('wait', taskId, '--timeout', 'nope'), /秒/)
})

test('CLI revisions select a deliverable, leave it alone on omission, and release it only with --require none', async (t) => {
  const { fauxProvider, fauxAssistantMessage: answer } =
    await import('@earendil-works/pi-ai/providers/faux')
  const gate = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const models = createModels()
  const faux = fauxProvider({ tokensPerSecond: 0 })
  models.setProvider(faux.provider)
  faux.setResponses([
    async () => {
      started.resolve()
      await gate.promise
      return answer('先前的答复')
    },
    (req) =>
      answer(
        JSON.stringify(req.messages).includes('用户已取消原先指定的文件要求') ? '文字就够' : '未取消',
      ),
  ])
  const folder = temp(t)
  const host = await startHost({ root: folder, port: 0, catalog: catalogFor(models, 'faux/faux-1') })
  t.after(async () => {
    gate.resolve()
    await host.close()
  })
  const client = new Local(host.url, host.secret)
  const run = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [resolve('src/host/main.ts'), '--home', folder, ...args],
      { timeout: 12000 },
    )
    return JSON.parse(stdout)
  }
  const { taskId } = await run('send', '核对收支')
  await started.promise
  const current = async () => (await client.item(taskId)).turns[0]!
  await run(
    'revise',
    taskId,
    '请生成工作簿',
    '--require',
    'workbook',
    '--file',
    'examples/materials/orders.csv',
  )
  assert.equal((await current()).required, 'workbook')
  await run('revise', taskId, '只看华东')
  assert.equal((await current()).required, 'workbook')
  await run('revise', taskId, '只需要口头说明', '--require', 'none')
  assert.equal((await current()).required, undefined)
  assert.equal((await current()).correction?.required, null)
  gate.resolve()
  await until(async () => (await current()).status === 'done')
  assert.equal((await current()).reply, '文字就够')
  await assert.rejects(run('send', '不能隐式取消', '--require', 'none'))
})

test('a paired controller, CLI and stdio MCP agree on the missing source and compare-and-set continuation', async (t) => {
  const folder = temp(t),
    dir = temp(t),
    main = resolve('src/host/main.ts')
  const file = resolve(dir, '初始.txt'),
    last = resolve(dir, 'HB-34.txt')
  writeFileSync(file, '下一站 HB-34.txt。')
  writeFileSync(last, '交接代码 TR-768。')
  const service = await chatService((_, i) => {
    if (i === 0 || i === 3) return { tool: 'read_material', args: { source: '1' } }
    return {
      text: i === 1 ? '还缺原件。' : i === 2 ? '仍在等待。' : '初始.txt → HB-34.txt，交接代码 TR-768。',
    }
  })
  const host = await startHost({
    root: folder,
    port: 0,
    modelEnv: { CW_OLLAMA: '0' },
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  })
  const mcp = new Client({ name: 'outcome-test', version: '1' })
  t.after(async () => {
    await mcp.close()
    await host.close()
    await service.close()
  })
  const local = new Local(host.url, host.secret)
  await local.changeModels(connection(service.baseUrl))
  const phone = new Local(host.connectUrl!, '7'.repeat(64))
  const { code } = (await local.manage({
    kind: 'invite',
    access: 'control',
  })) as import('../src/protocol/connect.ts').Invitation
  const device = await phone.pair({ code, installation: '7'.repeat(64), label: '随身控制端' })
  await local.manage({ kind: 'approve', deviceId: device.id, access: 'control' })
  const cli = async (...args: string[]) => {
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [main, '--home', folder, ...args],
        { timeout: 12000 },
      )
      return { status: 0, item: JSON.parse(stdout) }
    } catch (e) {
      const error = e as { code: number; stdout: string }
      if (error.code !== 3) throw e
      return { status: error.code, item: JSON.parse(error.stdout) }
    }
  }
  const a = await cli(
    'send',
    '从初始.txt 追溯，按顺序列出文件名和最终交接代码。',
    '--file',
    file,
    '--wait',
  )
  assert.equal(a.status, 3)
  const taskId = a.item.task.id,
    first = a.item.turns[0]
  assert.match(first.outcome.remaining[0].detail, /HB-34/)
  assert.deepEqual((await phone.item(taskId)).task.outcome, first.outcome)
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [main, '--home', folder, 'mcp', '--workspace'],
    }),
  )
  const page = await mcp.callTool({ name: 'get_task', arguments: { taskId } })
  assert.deepEqual(
    JSON.parse((page.content as { text: string }[])[0]!.text).task.outcome,
    first.outcome,
  )
  const resume = (key: string) =>
    mcp.callTool({
      name: 'send_message',
      arguments: { taskId, continueFrom: first.id, requestId: key, text: '继续核对。' },
    })
  assert.ok(!(await resume('first-resume')).isError)
  await until(async () => !(await local.item(taskId)).task.active)
  assert.equal((await resume('stale-resume')).isError, true)
  const b = await cli('wait', taskId)
  assert.equal(b.status, 3)
  assert.equal(b.item.turns[1].continueFrom, first.id)
  const c = await cli(
    'send',
    '继续核对，已补齐。',
    '--file',
    last,
    '--task',
    taskId,
    '--continue-from',
    b.item.turns[1].id,
    '--wait',
  )
  assert.equal(c.status, 0)
  assert.equal(c.item.task.status, 'done')
  assert.equal(c.item.turns.length, 3)
  assert.equal((await phone.item(taskId)).task.status, 'done')
  assert.equal((await cli('wait', taskId, '--turn', first.id)).status, 3)
})

test('CLI, MCP and an active host share one question and append preparation without implicitly answering', async (t) => {
  const root = temp(t)
  const service = await chatService((req, i) => {
    const history = JSON.stringify(req.messages)
    if (!i) return { tool: 'ask_user', args: { question: '哪种底座？' } }
    if (i === 1) return { text: history.includes('先看载重') ? '上限 17 公斤' : '没有载重要求' }
    if (i === 2) return { text: history.includes('看包装') ? '双层护角' : '没有包装要求' }
    return {
      text:
        history.includes('木座') && history.includes('17 公斤') && history.includes('双层护角')
          ? '木座 · 17 公斤 · 双层护角'
          : '资料不全',
    }
  })
  const host = await startHost({ root, port: 0, modelEnv: { CW_OLLAMA: '0' } })
  const api = new Local(host.url, host.secret)
  const mcp = new Client({ name: 'preparation', version: '1' })
  t.after(async () => {
    await mcp.close()
    await host.close()
    await service.close()
  })
  const main = resolve('src/host/main.ts')
  await api.changeModels(connection(service.baseUrl))
  const start = await api.dispatch(
    envelope(await api.home(), { kind: 'task.start', agentId: 'default', text: '请问我选哪类底座。' }),
  )
  const taskId = start.taskId!,
    turnId = start.turnId!
  const row = async () => (await api.item(taskId)).turns[0]!
  const q = await until(async () => (await row()).requests[0])
  await promisify(execFile)(
    process.execPath,
    [main, '--home', root, 'prepare', taskId, q.id, '先看载重。'],
    { timeout: 9000 },
  )
  const wait = async (count: number) =>
    until(async () => {
      const r = await row(),
        p = r.requests[0]?.preparation
      return p?.parked && p.history.length === count && !r.requests[0]?.answer && p
    })
  assert.match((await wait(1)).history[0]!.summary!, /17 公斤/)
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [main, '--home', root, 'mcp', '--workspace'],
    }),
  )
  const ids = { taskId, turnId, questionId: q.id }
  const action = {
    name: 'prepare_while_waiting',
    arguments: { ...ids, requestId: 'provisionalPacking', text: '再看包装。' },
  }
  for (let i = 0; i < 2; i++) {
    const reply = await mcp.callTool(action)
    assert.ok(!reply.isError, JSON.stringify(reply.content))
  }
  assert.match((await wait(2)).history[1]!.summary!, /双层护角/)
  assert.equal((await row()).status, 'waiting')
  const reply = await mcp.callTool({
    name: 'answer_question',
    arguments: { ...ids, requestId: 'actualChoice', answer: '木座' },
  })
  assert.ok(!reply.isError, JSON.stringify(reply.content))
  await until(async () => !(await api.item(taskId)).task.active)
  assert.equal((await row()).reply, '木座 · 17 公斤 · 双层护角')
  assert.equal(service.calls.length, 4)
})

test('CLI and workspace MCP can each declare multiple independent drafts against the same unanswered question', async (t) => {
  const root = temp(t)
  const files = ['north.md', 'south.md', 'east.txt', 'west.txt']
  const write = (name: string) => ({ tool: 'write_document', args: { name, body: '记录 ' + name } })
  const events = [
    { tool: 'ask_user', args: { question: '选择什么纸张？' } },
    write(files[0]!),
    write(files[1]!),
    { text: '两份草稿' },
    write(files[2]!),
    write(files[3]!),
    { text: '另两份草稿' },
    { text: '纸张已记录' },
  ]
  const service = await chatService((_, i) => events[i] ?? { text: '结束' })
  const host = await startHost({ root, port: 0, modelEnv: { CW_OLLAMA: '0' } })
  const api = new Local(host.url, host.secret)
  const mcp = new Client({ name: 'drafts', version: '1' })
  t.after(async () => {
    await mcp.close()
    await host.close()
    await service.close()
  })
  const main = resolve('src/host/main.ts')
  await api.changeModels(connection(service.baseUrl))
  const start = await api.dispatch(
    envelope(await api.home(), { kind: 'task.start', agentId: 'default', text: '请先问我纸张。' }),
  )
  const taskId = start.taskId!,
    turnId = start.turnId!
  const item = () => api.item(taskId)
  const q = await until(async () => (await item()).turns[0]?.requests[0])
  await promisify(execFile)(
    process.execPath,
    [
      main,
      '--home',
      root,
      'prepare',
      taskId,
      q.id,
      '写南北方向。',
      '--draft',
      files[0]!,
      '--draft',
      files[1]!,
    ],
    { timeout: 9000 },
  )
  const parked = (n: number) =>
    until(async () => {
      const p = (await item()).turns[0]?.requests[0]?.preparation
      return p?.parked && p.history.length === n
    })
  await parked(1)
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [main, '--home', root, 'mcp', '--workspace'],
    }),
  )
  const action = {
    name: 'prepare_while_waiting',
    arguments: {
      taskId,
      turnId,
      questionId: q.id,
      requestId: 'drafts-cross-client',
      text: '写另外两份。',
      prepareFiles: [{ name: files[2] }, files[3]],
    },
  }
  for (let i = 0; i < 2; i++) {
    const result = await mcp.callTool(action)
    assert.ok(!result.isError, JSON.stringify(result.content))
  }
  await parked(2)
  const after = await item()
  assert.equal(after.turns[0]!.requests[0]!.answer, undefined)
  assert.equal(after.task.status, 'waiting')
  assert.deepEqual(after.artifacts.map((a) => a.name).sort(), files.sort())
  assert.ok(after.artifacts.every((a) => a.editions.length === 1))
  await api.dispatch(
    envelope(await api.home(), {
      kind: 'request.respond',
      taskId,
      turnId,
      revision: q.revision,
      requestId: q.id,
      answer: '白纸',
    }),
  )
  await until(async () => !(await item()).task.active)
})

test('CLI compares, applies and reverses one actual group, and retries the same receipt after a lost reply', async (t) => {
  const root = temp(t),
    folder = temp(t)
  const files = ['schedule.md', 'brief.txt']
  const original = '新馆 甲门\n展台 西侧\n'
  const draft = original.replace('甲门', '乙门')
  for (const f of files) writeFileSync(resolve(folder, f), original)
  const service = await chatService((_, i) => {
    const name = files[Math.floor(i / 2)]!
    return i < 4
      ? i % 2
        ? { tool: 'write_document', args: { name, body: draft.trim() } }
        : { tool: 'read_material', args: { source: name } }
      : { text: '已准备好。' }
  })
  const host = await startHost({ root, port: 0, modelEnv: { CW_OLLAMA: '0' } })
  const api = new Local(host.url, host.secret)
  t.after(async () => {
    await host.close()
    await service.close()
  })
  await api.changeModels(connection(service.baseUrl))
  const entry = await api.addRoot(folder)
  const start = await api.dispatch(
    envelope(await api.home(), {
      kind: 'task.start',
      agentId: 'default',
      roots: [entry.id],
      text: '请直接改 schedule.md 和 brief.txt 两份原件，把甲门改为乙门。',
    }),
  )
  const taskId = start.taskId!,
    turnId = start.turnId!
  const item = () => api.item(taskId)
  await until(async () => !(await item()).task.active)
  const cli = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [resolve('src/host/main.ts'), '--home', root, ...args],
          { timeout: 9000 },
        )
      ).stdout,
    )
  for (const op of ['apply', 'undo'] as const) {
    const args = ['original-group', taskId, turnId, op]
    for (const row of (await item()).turns[0]!.originals!) {
      const id = row.source!.id
      const preview = await cli('original-diff', taskId, turnId, id)
      assert.equal(preview.operation, op)
      args.push(id, preview.token)
    }
    args.push('--request-id', 'once-' + op + '-group')
    const results = await cli(...args)
    assert.equal(results.length, 2)
    assert.equal(results[0].record.group.id, results[1].record.group.id)
    assert.equal(results[0].current, 'matching')
    const replay = await cli(...args)
    assert.equal(replay[1].record.id, results[1].record.id)
    for (const f of files)
      assert.equal(readFileSync(resolve(folder, f), 'utf8'), op === 'apply' ? draft : original)
  }
})

test('CLI method trial returns the new task with only the sample, leaves approval open and does not modify the method', async (t) => {
  const root = temp(t)
  const service = await chatService((req, i) => {
    if (!i) return { text: 'GL-71' }
    if (i === 1)
      return {
        tool: 'save_method',
        args: {
          name: '摘录',
          description: '保留单号和日期',
          instructions: '只列日期和单号。日期缺失则填待定。',
        },
      }
    const input = JSON.stringify(req.messages)
    if (input.includes('PY-83'))
      return { text: input.includes('GL-71') ? '带入旧记录' : '待定 · PY-83' }
    return { text: '选择已收到。' }
  })
  const host = await startHost({ root, port: 0, modelEnv: { CW_OLLAMA: '0' } })
  const api = new Local(host.url, host.secret)
  t.after(async () => {
    await host.close()
    await service.close()
  })
  await api.changeModels(connection(service.baseUrl))
  const send = async (action: Parameters<typeof envelope>[1]) =>
    api.dispatch(envelope(await api.home(), action))
  const id = (
    await send({
      kind: 'method.save',
      agentId: 'default',
      revision: 0,
      enabled: true,
      name: '摘录',
      description: '登记单号',
      instructions: '只列单号。',
    })
  ).entityId!
  const start = await send({
    kind: 'task.start',
    agentId: 'default',
    methodId: id,
    methodRevision: 1,
    text: '单号 GL-71',
  })
  const taskId = start.taskId!
  await until(async () => !(await api.item(taskId)).task.active)
  const turnId = (
    await send({ kind: 'task.send', taskId, text: '请更新这个方法，单号前增加日期，缺时写待定。' })
  ).turnId!
  const req = await until(async () => (await api.item(taskId)).turns.at(-1)?.requests[0])
  const cli = async (...args: string[]) =>
    JSON.parse(
      (
        await promisify(execFile)(
          process.execPath,
          [resolve('src/host/main.ts'), '--home', root, ...args],
          { timeout: 9000 },
        )
      ).stdout,
    )
  const trial = await cli('method-try', taskId, req.id, '新单号 PY-83', '--wait')
  assert.notEqual(trial.task.id, taskId)
  assert.equal(trial.turns[0].reply, '待定 · PY-83')
  const pending = (await api.item(taskId)).turns.at(-1)!
  assert.equal(pending.status, 'waiting')
  assert.equal(pending.requests[0]!.methodChange?.trialTaskId, trial.task.id)
  assert.equal(pending.requests[0]!.methodChange?.saved, undefined)
  await send({
    kind: 'request.respond',
    taskId,
    turnId,
    requestId: req.id,
    revision: req.revision,
    answer: '拒绝',
  })
  await until(async () => !(await api.item(taskId)).task.active)
  assert.equal((await api.item(taskId)).turns.at(-1)?.requests[0]?.methodChange?.saved, undefined)
})

test('CLI and MCP evaluate identical samples, only the owner saves a schedule against that version', async (t) => {
  const home = temp(t),
    dir = temp(t)
  const main = resolve('src/host/main.ts')
  const host = await startHost({ root: home, port: 0, catalog: catalogFor(createModels()) })
  const mcp = new Client({ name: 'proof', version: '1' })
  t.after(async () => {
    await mcp.close()
    await host.close()
  })
  const cli = async (...args: string[]) =>
    JSON.parse(
      (await promisify(execFile)(process.execPath, [main, '--home', home, ...args], { timeout: 12000 }))
        .stdout,
    )
  const filename = 'proof.tsv',
    sample = '序号\t质量\nK1\t良\nK2\t优\n'
  writeFileSync(resolve(dir, filename), sample)
  const root = await cli('root', dir)
  const rule = { key: '序号', where: [{ column: '质量', op: 'eq', value: '优' }] }
  const preview = await cli('watch-preview', root.id, filename, JSON.stringify(rule))
  assert.equal(preview.matches, 1)
  await mcp.connect(
    new StdioClientTransport({ command: process.execPath, args: [main, '--home', home, 'mcp'] }),
  )
  const response = await mcp.callTool({
    name: 'preview_watch',
    arguments: { format: 'tsv', sample, rule },
  })
  const external = JSON.parse((response.content as { text: string }[])[0]!.text)
  assert.deepEqual(external.examples, preview.examples)
  assert.equal(external.hash, preview.hash)
  const payload = JSON.stringify({
    source: preview.source,
    name: '观测',
    text: '/提醒 检查',
    cron: '0 12 * * *',
    enabled: true,
    agentId: 'default',
    timezone: 'UTC',
    revision: 0,
  })
  const request = ['watch-save', payload, preview.hash, '--request-id', 'sample-once']
  const saved = await cli(...request)
  assert.equal(saved.revision, 1)
  assert.deepEqual(await cli(...request), saved)
  writeFileSync(resolve(dir, filename), sample + 'K3\t良\n')
  await assert.rejects(cli('watch-save', payload, preview.hash), /预览后/)
  const api = new Local(host.url, host.secret)
  assert.equal((await api.home()).schedules.length, 1)
})
