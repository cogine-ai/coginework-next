import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { Client as External } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import { startHost } from '../src/host/server.ts'
import { temp, until } from './helpers.ts'

async function launcher(root: string, client?: string) {
  const mcp = new External({ name: 'driver', version: '1' })
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        resolve('src/host/main.ts'),
        '--home',
        root,
        'mcp',
        ...(client ? ['--client', client] : []),
      ],
    }),
  )
  return {
    close: () => mcp.close(),
    async call(name: string, args: Record<string, unknown> = {}, error = false) {
      const response = await mcp.callTool({ name, arguments: args })
      const text = (response.content as { text: string }[])[0]!.text
      assert.equal(!!response.isError, error, text)
      return error ? text : JSON.parse(text)
    },
  }
}

test('MCP launchers isolate receipts, search, commands and versions; reopening resumes the same namespace', async (t) => {
  const root = temp(t)
  const open = () => startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  let host = await open()
  t.after(async () => host.close())
  const a = await launcher(root)
  const b = await launcher(root, 'editor')
  t.after(() => a.close())
  t.after(() => b.close())
  const requestId = 'same-identifier'
  const msg = { requestId, text: '/笔记 雾凇片区 A\n独立任务' }
  const x = await a.call('start_task', msg)
  assert.deepEqual(await a.call('start_task', msg), x)
  assert.equal((await b.call('get_submission', { requestId })).state, 'unknown')
  const y = await b.call('start_task', { ...msg, text: '/笔记 雾凇片区 B\n另一项任务' })
  assert.notEqual(x.taskId, y.taskId)
  await a.call('start_task', { ...msg, text: '不允许换内容' }, true)
  const first = await until(async () => {
    const work = await a.call('get_task', { taskId: x.taskId })
    return work.task.status === 'done' && work
  })
  const artifactId = first.artifacts[0].id
  const version = { taskId: x.taskId, artifactId, version: 1 }
  assert.match((await a.call('read_artifact', version)).text, /独立任务/)
  for (const q of ['', '雾凇', '雾凇片区']) {
    const results = await a.call('list_tasks', { query: q })
    assert.deepEqual(
      results.tasks.map((t: { id: string }) => t.id),
      [x.taskId],
    )
    assert.equal(results.hasMore, false)
    assert.equal((await b.call('list_tasks', { query: q })).tasks[0].id, y.taskId)
  }
  const attack = { taskId: x.taskId }
  await b.call('get_task', attack, true)
  await b.call('send_message', { ...attack, requestId: 'a-second-request', text: '改一下' }, true)
  await b.call(
    'stop_turn',
    { ...attack, requestId: 'a-second-request', turnId: x.turnId, attempt: 1 },
    true,
  )
  await b.call('read_artifact', version, true)
  await b.call('read_artifact', { ...version, taskId: y.taskId }, true)
  const owner = new Client(host.url, host.secret)
  const page = await owner.home()
  assert.equal(page.tasks.length, 2)
  const fork = await owner.dispatch(
    envelope(page, { kind: 'task.branch', mode: 'aside', taskId: x.taskId }),
  )
  await a.call('get_task', { taskId: fork.taskId }, true)
  const scoped = owner.delegate({ via: 'mcp', client: 'default', workspace: false })
  const connection = await scoped.home()
  assert.deepEqual(Object.keys(connection.agents[0]!).sort(), ['id', 'name'])
  await assert.rejects(
    scoped.dispatch(envelope(page, { kind: 'task.update', taskId: x.taskId, archived: true })),
    /只支持/,
  )
  await assert.rejects(
    scoped.dispatch(
      envelope(page, { kind: 'task.send', taskId: x.taskId, text: 'read', files: ['private-file'] }),
    ),
    /私有资料/,
  )
  await a.close()
  await b.close()
  await host.close()
  host = await open()
  const reopened = await launcher(root)
  t.after(() => reopened.close())
  assert.deepEqual(await reopened.call('get_submission', { requestId }), {
    state: 'accepted',
    receipt: x,
  })
  assert.deepEqual(await reopened.call('start_task', msg), x)
  assert.match((await reopened.call('read_artifact', version)).text, /独立任务/)
})
