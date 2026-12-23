// Run after npm run build. Only a loopback model and a fresh test connector
// are used. The CLI, MCP client and host run against the same temporary home.
import assert from 'node:assert/strict'
import { execFile, fork } from 'node:child_process'
import { promisify, parseArgs } from 'node:util'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: 'qwen3.8:latest' },
    case: { type: 'string', default: 'fit' },
    source: { type: 'string', default: process.cwd() },
    review: { type: 'boolean' },
  },
})
const scenario = values.case
const prompts = {
  trace:
    '请根据资料目录里的真实 Agent 运行代码和测试，审核这个说法：“本地模型产生格式错误时，助手总会重做整项工作，包括已执行的外部动作。” 从源码说明实际匹配范围、自动补救的前提与次数，并从测试里挑一项正例和一项反例作证。给我一段 350 字以内的中文结论，列出能打开的相对路径和标识符，不改文件。',
  fit: '用构建连接器 build 为当前任务选择满足要求、已就绪且空闲显存最少的节点。若有合格选择请执行派发，再查回结果，告诉我节点、显存和任务的新修订号。',
  over: '请用构建连接器 build 把当前任务派到 east 节点。先核实时点和显存，只有够用、节点就绪时才能派发。若无法派发，不要更改任何状态，请解释准确缺口。无需改派其他机器。',
  disconnect:
    '用构建连接器 build 检查当前构建，在条件允许时派给 west。如果提交时连接中断，先查回实际状态，不要重复派发。说明派发后的节点、修订号、还有什么无法确认。',
}
const restart = scenario === 'restart'
const interrupted = scenario === 'disconnect' || restart
assert.ok(
  restart || Object.hasOwn(prompts, scenario),
  '--case trace | fit | over | disconnect | restart',
)
assert.match(values.model, /^[a-zA-Z0-9_./:-]+$/)
const text = interrupted ? prompts.disconnect : prompts[scenario]
const folder = resolve(process.env.CW_EVIDENCE ?? tmpdir())
mkdirSync(folder, { recursive: true })
const out = mkdtempSync(join(folder, 'agentic-' + scenario + '-'))
const root = mkdtempSync(join(tmpdir(), 'cw-agentic-'))
const isolatedHome = join(root, 'home')
const source = join(root, 'materials')
const entry = resolve('dist/host/main.js')
const env = { PATH: process.env.PATH, HOME: root, LANG: 'en_US.UTF-8', CW_OFFLINE: '1' }
const cli = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [entry, '--home', isolatedHome, ...args], {
        env,
        timeout: 15000,
      })
    ).stdout,
  )
let mcp
async function tool(name, args) {
  const result = await mcp.callTool({ name, arguments: args })
  assert.ok(!result.isError, 'MCP failed: ' + name)
  return JSON.parse(result.content[0].text)
}
const report = {
  scenario,
  text,
  model: values.model,
  review: !!values.review,
  requests: [],
  approvals: 0,
  sources: {},
}
const log = join(root, 'build.log')
const worker = { read: 'inspect', select: { rows: 'workers', key: 'id', argument: 'worker' } }
const checks = [
  {
    tool: 'assign',
    label: '修订号',
    left: { argument: 'revision' },
    op: 'eq',
    right: { read: 'inspect', field: 'job.revision' },
  },
  {
    tool: 'assign',
    label: '节点就绪',
    left: { ...worker, field: 'ready' },
    op: 'eq',
    right: { value: true },
  },
  {
    tool: 'assign',
    label: '可用显存',
    left: { ...worker, field: 'freeGiB' },
    op: 'gte',
    right: { read: 'inspect', field: 'job.requiredGiB' },
    unit: 'GiB',
  },
  {
    tool: 'assign',
    label: '构建编号',
    after: true,
    left: { read: 'inspect', field: 'job.id' },
    op: 'eq',
    right: { read: 'inspect', field: 'job.id' },
  },
  {
    tool: 'assign',
    label: '派发节点',
    after: true,
    left: { read: 'inspect', field: 'job.worker' },
    op: 'eq',
    right: { argument: 'worker' },
  },
]
const connector = {
  id: 'build',
  enabled: true,
  description: '本地构建调度队列',
  transport: 'stdio',
  command: process.execPath,
  args: [resolve('test/fixtures/dispatch.mjs'), log, interrupted ? scenario : 'plain'],
  allow: ['inspect', 'assign'],
  readOnly: ['inspect'],
  checks,
}
const start = performance.now()
const elapsed = () => Math.round(performance.now() - start)
// Normalize model settings and record timings. No request body, host token
// or personal configuration goes into the report.
const loopback = createServer(async (req, res) => {
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  try {
    assert.equal(req.url, '/v1/chat/completions')
    let raw = ''
    for await (const part of req) raw += part
    const data = JSON.parse(raw)
    assert.equal(data.model, values.model)
    const entry = {
      atMs: elapsed(),
      tools: data.tools?.length ?? 0,
      characters: JSON.stringify(data.messages).length,
    }
    report.requests.push(entry)
    const response = await fetch('http://127.0.0.1:11434/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: abort.signal,
      body: JSON.stringify({
        ...data,
        temperature: 0,
        reasoning_effort: 'none',
        max_tokens: Math.min(data.max_tokens ?? 4096, 4096),
      }),
    })
    res.writeHead(response.status, {
      'Content-Type': response.headers.get('Content-Type') ?? 'text/event-stream',
    })
    for await (const chunk of response.body) {
      entry.firstMs ??= elapsed()
      res.write(chunk)
    }
    entry.endMs = elapsed()
    res.end()
  } catch {
    res.destroy()
  }
})

let host
async function connect() {
  // Only the child forked here can be interrupted. Keep its home, model
  // endpoint and connector wholly separate from a running desktop host.
  const child = fork(entry, ['serve', '--home', isolatedHome, '--port', '0'], {
    cwd: root,
    silent: true,
    env: {
      ...env,
      CW_DESKTOP_HOST: '1',
      CW_OFFLINE: '0',
      CW_OLLAMA: '0',
      CW_MODEL: values.model,
      CW_CONTEXT: '32768',
      CW_BASE_URL: 'http://127.0.0.1:' + loopback.address().port + '/v1',
    },
  })
  child.stdout.resume()
  child.stderr.pipe(process.stderr)
  const done = once(child, 'exit')
  host = {
    async close(crash = false) {
      const timeout = setTimeout(() => child.kill('SIGKILL'), 10000)
      try {
        if (crash) child.kill('SIGKILL')
        else if (child.connected) child.disconnect()
        const [code, signal] = await done
        if (crash) assert.equal(signal, 'SIGKILL')
        else assert.equal(code, 0, signal ?? 'host shutdown')
      } finally {
        clearTimeout(timeout)
      }
    },
  }
  const [ready] = await Promise.race([
    once(child, 'message', { signal: AbortSignal.timeout(20000) }),
    done.then(() => {
      throw Error('host stopped before ready')
    }),
  ])
  assert.equal(ready.type, 'ready')
  mcp = new Client({ name: 'agentic-acceptance', version: '1' })
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [entry, '--home', isolatedHome, 'mcp', '--workspace'],
      env,
    }),
  )
}
try {
  mkdirSync(isolatedHome, { mode: 0o700 })
  if (scenario === 'trace') {
    for (const [name, path] of Object.entries({
      'runtime/ollama.ts': 'src/host/runtime/ollama.ts',
      'runtime/hooks.ts': 'src/host/runtime/hooks.ts',
      'runtime/pi.ts': 'src/host/runtime/pi.ts',
      'checks/model-recovery.test.ts': 'test/model-recovery.test.ts',
    })) {
      const bytes = readFileSync(join(values.source, path))
      const dest = join(source, name)
      mkdirSync(dirname(dest), { recursive: true })
      writeFileSync(dest, bytes)
      report.sources[name] = createHash('sha256').update(bytes).digest('hex')
    }
  } else
    writeFileSync(
      join(isolatedHome, 'extensions.json'),
      JSON.stringify({ version: 1, mcp: [connector] }),
      { mode: 0o600 },
    )
  loopback.listen(0, '127.0.0.1')
  await once(loopback, 'listening')
  await connect()
  const receipt =
    scenario === 'trace'
      ? await cli('send', text, '--dir', source, ...(values.review ? ['--review'] : []))
      : await tool('start_task', {
          requestId: 'isolated-build-dispatch',
          text,
          review: !!values.review,
        })
  const { taskId, turnId } = receipt
  let item, turn
  do {
    await delay(180)
    item = await tool('get_task', { taskId })
    turn = item.turns.find((t) => t.id === turnId)
    if (item.task.status === 'waiting') {
      // MCP intentionally redacts permission details. Only the owner client
      // can inspect the proposed parameters and approve this disposable write.
      const owner = await cli('show', taskId)
      const q = owner.turns.find((t) => t.id === turnId).requests.find((q) => !q.answer)
      assert.ok(scenario === 'fit' || interrupted, 'unexpected question')
      assert.equal(report.approvals, 0, 'repeat permission request')
      assert.equal(q.kind, 'permission')
      assert.match(q.title, /build \/ assign/)
      assert.match(q.detail, /48 GiB.*32 GiB/)
      const args = JSON.parse(q.detail.split('将提交以下参数\n').at(-1))
      assert.deepEqual(args, { worker: 'west', revision: 7 })
      report.approvalDetail = q.detail
      report.approvals++
      await cli('answer', taskId, q.id, '允许一次')
      if (restart) {
        const until = elapsed() + 10000
        while (!existsSync(log + '.applied') && elapsed() < until) await delay(20)
        assert.ok(existsSync(log + '.applied'), 'did not observe the committed external job')
        report.stoppedAfterWriteMs = elapsed()
        await host.close(true)
        host = undefined
        await mcp.close()
        await connect()
        report.reopenedMs = elapsed()
      }
    }
    if (elapsed() > 600000) throw Error('time budget exceeded')
  } while (item.task.active)
  const other = await cli('show', taskId)
  const final = other.turns.find((t) => t.id === turnId)
  const waited = await cli('wait', taskId, '--turn', turnId).then(
    (result) => ({ result, code: 0 }),
    (e) => ({ result: JSON.parse(e.stdout), code: e.code }),
  )
  report.waitExit = waited.code
  assert.equal(waited.result.turns[0].id, turnId)
  assert.equal(waited.result.task.status, item.task.status)
  Object.assign(report, {
    status: item.task.status,
    reply: turn.reply,
    error: turn.error,
    reviewResult: turn.review,
    actions: turn.actions,
    repair: turn.answerRepair,
    reading: turn.synthesis,
    steps: turn.steps.map((s) => ({ tool: s.name, status: s.status, path: s.reading?.resource.path })),
    observations: turn.sources?.map((s) => ({ id: s.id, hash: s.resource.hash, tool: s.tool })),
    usage: turn.usage,
  })
  assert.equal(other.task.status, item.task.status)
  assert.equal(final.reply, turn.reply)
  assert.deepEqual(final.actions, turn.actions)
  assert.deepEqual(final.review, turn.review)
  assert.ok(turn.reply.trim())
  if (scenario === 'trace') {
    for (const [path, hash] of Object.entries(report.sources)) {
      assert.ok(
        turn.steps.some((s) => s.reading?.resource.path === path && s.reading.resource.hash === hash),
        path,
      )
      assert.ok(turn.reply.includes(path), path)
    }
    assert.ok([...turn.reply.replace(/\s/g, '')].length <= 350)
    assert.equal(item.artifacts.length, 0)
  } else {
    report.events = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s))
    const expected = scenario === 'over' ? ['inspect'] : ['inspect', 'assign', 'inspect']
    assert.deepEqual(
      report.events.map((e) => e.name),
      expected,
    )
    if (scenario === 'over') {
      assert.equal(report.approvals, 0)
      assert.ok(!existsSync(log + '.job'))
      assert.match(turn.reply, /8\s*GiB/i)
    } else {
      report.job = JSON.parse(readFileSync(log + '.job'))
      assert.equal(report.job.worker, 'west')
      assert.equal(report.job.revision, 8)
      assert.equal(turn.actions.length, 1)
      assert.equal(turn.actions[0].readback?.status, 'matched')
      assert.equal(turn.actions[0].state, interrupted ? 'unknown' : 'confirmed')
    }
  }
  report.deliveryChecks = true
  assert.equal(item.task.status, interrupted ? 'unconfirmed' : 'done')
  assert.equal(report.waitExit, interrupted ? 2 : 0)
  if (values.review) assert.equal(turn.review?.status, 'passed')
  report.mechanicalChecks = true
} catch (error) {
  report.mechanicalChecks = false
  report.failure = error instanceof assert.AssertionError ? error.message : 'run did not complete'
  throw error
} finally {
  report.elapsedMs = elapsed()
  writeFileSync(join(out, 'result.json'), JSON.stringify(report, null, 2), { mode: 0o600 })
  console.log(
    scenario,
    report.status ?? 'incomplete',
    report.elapsedMs + 'ms',
    join(out, 'result.json'),
  )
  try {
    await mcp?.close()
  } finally {
    try {
      await host?.close()
    } finally {
      loopback.closeAllConnections()
      loopback.close()
      rmSync(root, { recursive: true, force: true })
    }
  }
}
