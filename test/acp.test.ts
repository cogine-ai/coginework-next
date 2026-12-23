import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { Readable, Writable } from 'node:stream'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  ClientApp,
  PROTOCOL_VERSION,
  ndJsonStream,
  type NewSessionRequest,
  type PromptRequest,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import { startHost } from '../src/host/server.ts'
import { temp, until } from './helpers.ts'
import { chatService, connection } from './fixtures/chat-service.ts'

async function editor(t: TestContext, root: string, client = 'zed') {
  const child = spawn(
    process.execPath,
    [resolve('src/host/main.ts'), 'acp', '--home', root, '--client', client],
    { stdio: 'pipe' },
  )
  const exited = once(child, 'exit')
  const errors: string[] = []
  child.stderr.on('data', (chunk) => errors.push(String(chunk)))
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill()
    await exited
  })
  const updates: SessionUpdate[] = []
  const reads: string[] = []
  const questions: string[] = []
  const sdk = new ClientApp({ name: 'integration-test' })
  sdk.onNotification('session/update', ({ params }) => {
    updates.push(params.update)
  })
  sdk.onRequest('fs/read_text_file', ({ params }) => {
    reads.push(params.path)
    return { content: '未保存的库存数是 207' }
  })
  sdk.onRequest('elicitation/create', ({ params }) => {
    questions.push(params.message)
    return { action: 'accept', content: { answer: '按月' } }
  })
  const stream = ndJsonStream(
    Writable.toWeb(child.stdin),
    Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
  )
  const link = sdk.connect(stream)
  const agent = link.agent
  const hello = await agent.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: true }, elicitation: { form: {} } },
  })
  assert.equal(hello.agentCapabilities?.loadSession, true)
  assert.ok(hello.agentCapabilities?.sessionCapabilities?.list)
  const text = (kind = 'agent_message_chunk') =>
    updates
      .flatMap((u) =>
        (u.sessionUpdate === 'agent_message_chunk' || u.sessionUpdate === 'user_message_chunk') &&
        u.sessionUpdate === kind &&
        u.content.type === 'text'
          ? [u.content.text]
          : [],
      )
      .join('')
  const send = (sessionId: string, input: string) =>
    agent.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: input }] })
  async function close() {
    child.stdin.end()
    const [code] = await exited
    assert.equal(code, 0, errors.join(''))
  }
  return { agent, reads, updates, text, send, questions, close }
}

test('ACP stdio defers work until the first prompt, streams selections, accepts form answers and resumes after host restart', async (t) => {
  const root = temp(t)
  const cwd = temp(t)
  const release = Promise.withResolvers<void>()
  const service = await chatService((req, i) => {
    if (i === 0) return { text: '已经核对', hold: release.promise, tail: '，库存共 207 件。' }
    if (i === 1) return { tool: 'ask_user', args: { question: '按周还是按月？' } }
    return { text: JSON.stringify(req).includes('按月') ? '按月完成' : '没有回答' }
  })
  const options = { root, port: 0, modelEnv: { CW_OLLAMA: '0' } }
  let host = await startHost(options)
  t.after(async () => {
    release.resolve()
    await host.close()
    await service.close()
  })
  const owner = new Client(host.url, host.secret)
  await owner.changeModels(connection(service.baseUrl))
  const e = await editor(t, root)
  const session: NewSessionRequest = { cwd, mcpServers: [] }
  const { sessionId } = await e.agent.request('session/new', session)
  assert.equal((await owner.home()).tasks.length, 0)
  const file = resolve(cwd, 'unsaved.txt')
  const link = (path: string) => ({
    type: 'resource_link' as const,
    name: '库存',
    uri: pathToFileURL(path).href,
  })
  await assert.rejects(
    e.agent.request('session/prompt', {
      sessionId,
      prompt: [link(resolve(cwd, '..', 'unrelated.txt'))],
    }),
  )
  assert.equal(e.reads.length, 0)
  const query: PromptRequest = {
    sessionId,
    prompt: [
      { type: 'text', text: '核对库存' },
      { type: 'resource', resource: { text: '采购 17', uri: 'untitled:1' } },
      link(file),
    ],
  }
  const prompt = e.agent.request('session/prompt', query)
  await until(() => e.text() === '已经核对', 'live text')
  assert.deepEqual(e.reads, [file])
  assert.match(JSON.stringify(service.calls[0]?.messages), /未保存的库存数是 207/)
  assert.match(JSON.stringify(service.calls[0]?.messages), /采购 17/)
  const work = (await owner.home()).tasks[0]!
  assert.equal(work.origin, 'acp:zed')
  assert.deepEqual(work.roots, [])
  await assert.rejects(e.send(sessionId, '重叠请求'))
  release.resolve()
  assert.equal((await prompt).stopReason, 'end_turn')
  assert.equal(e.text(), '已经核对，库存共 207 件。')
  assert.equal((await e.send(sessionId, '选择统计周期')).stopReason, 'end_turn')
  assert.match(e.questions.join(''), /按周还是按月/)
  assert.match(e.text(), /按月完成/)
  await e.close()
  await host.close()
  host = await startHost(options)
  const f = await editor(t, root)
  assert.equal((await f.agent.request('session/list', { cwd: root })).sessions.length, 0)
  const history = await f.agent.request('session/list', { cwd })
  assert.deepEqual(
    history.sessions.map((x) => x.sessionId),
    [sessionId],
  )
  await assert.rejects(f.agent.request('session/load', { ...session, cwd: root, sessionId }))
  await f.agent.request('session/load', { ...session, sessionId })
  assert.match(f.text('user_message_chunk'), /核对库存.*选择统计周期/s)
  assert.match(f.text(), /207 件。按月完成/)
  assert.equal((await f.send(sessionId, '继续')).stopReason, 'end_turn')
  const resumed = new Client(host.url, host.secret)
  assert.equal((await resumed.item(work.id)).turns.length, 3)
  await f.close()
  const other = await editor(t, root, 'other')
  assert.equal((await other.agent.request('session/list', {})).sessions.length, 0)
  await assert.rejects(other.agent.request('session/load', { ...session, sessionId }))
  await other.close()
})

test('ACP cancellation only stops its own exact prompt; dropping the editor leaves admitted work running', async (t) => {
  const root = temp(t),
    cwd = temp(t)
  const ended = Promise.withResolvers<void>()
  const service = await chatService((_r, i) => ({
    text: i === 0 ? '第一轮生成中' : i === 1 ? '主机独立工作' : '掉线后继续',
    hold: ended.promise,
    tail: '。',
  }))
  const host = await startHost({ root, port: 0, modelEnv: { CW_OLLAMA: '0' } })
  t.after(async () => {
    ended.resolve()
    await host.close()
    await service.close()
  })
  const owner = new Client(host.url, host.secret)
  await owner.changeModels(connection(service.baseUrl))
  const e = await editor(t, root)
  const { sessionId } = await e.agent.request<'session/new'>('session/new', { cwd, mcpServers: [] })
  const prompt = e.send(sessionId, '请开始')
  await until(() => e.text() === '第一轮生成中')
  await e.agent.notify('session/cancel', { sessionId })
  assert.equal((await prompt).stopReason, 'cancelled')
  const home = await owner.home()
  const taskId = home.tasks[0]!.id
  assert.equal((await owner.item(taskId)).turns[0]?.status, 'stopped')
  const pushed = await owner.dispatch(envelope(home, { kind: 'task.send', taskId, text: '主机接手' }))
  await until(() => service.calls.length === 2)
  await e.agent.notify('session/cancel', { sessionId })
  await assert.rejects(e.send(sessionId, '避免并发'))
  assert.equal((await owner.item(taskId)).task.active, pushed.turnId)
  const second = await e.agent.request<'session/new'>('session/new', { cwd, mcpServers: [] })
  const interrupted = e.send(second.sessionId, '继续执行').catch(() => undefined)
  await until(() => e.text().includes('掉线后继续'))
  await e.close()
  await interrupted
  ended.resolve()
  await until(async () => (await owner.home()).tasks.every((t) => t.status === 'done'))
  const old = await owner.item(taskId)
  assert.equal(old.turns.length, 2)
  assert.equal(old.turns[1]!.reply, '主机独立工作。')
  const other = (await owner.home()).tasks.find((t) => t.id !== taskId)!
  assert.equal((await owner.item(other.id)).turns[0]?.reply, '掉线后继续。')
})
