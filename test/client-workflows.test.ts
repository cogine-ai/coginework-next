import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { startHost } from '../src/host/server.ts'
import { temp, until } from './helpers.ts'
import { Client as Local } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import { chatService, connection } from './fixtures/chat-service.ts'
import { printJob } from './fixtures/print-job.ts'

const main = resolve('src/host/main.ts')
function command(folder: string) {
  return async (status: number, ...args: string[]) => {
    let code = 0,
      text = ''
    try {
      text = (
        await promisify(execFile)(process.execPath, [main, '--home', folder, ...args], {
          timeout: 12000,
        })
      ).stdout
    } catch (error) {
      const e = error as { code: number; stdout: string }
      if (!e.stdout) throw error
      code = e.code
      text = e.stdout
    }
    assert.equal(code, status, args[0] + ' · ' + text.slice(0, 140))
    return JSON.parse(text)
  }
}
async function clients(t: TestContext, respond: Parameters<typeof chatService>[0]) {
  const folder = temp(t)
  const service = await chatService(respond)
  const host = await startHost({
    root: folder,
    port: 0,
    modelEnv: { CW_OLLAMA: '0' },
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  })
  const mcp = new Client({ name: 'task-reader', version: '1' })
  t.after(async () => {
    await mcp.close()
    await host.close()
    await service.close()
  })
  const owner = new Local(host.url, host.secret)
  await owner.changeModels(connection(service.baseUrl))
  const phone = new Local(host.connectUrl!, 'd'.repeat(64))
  const { code } = (await owner.manage({
    kind: 'invite',
    access: 'control',
  })) as import('../src/protocol/connect.ts').Invitation
  const device = await phone.pair({ code, installation: 'd'.repeat(64), label: '前台手机' })
  await owner.manage({ kind: 'approve', deviceId: device.id, access: 'control' })
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [main, '--home', folder, 'mcp', '--workspace'],
    }),
  )
  const cli = command(folder)
  async function agree(taskId: string, status: number, state: string) {
    const result = await cli(status, 'wait', taskId)
    const control = await phone.item(taskId)
    const page = await mcp.callTool({ name: 'get_task', arguments: { taskId } })
    assert.ok(!page.isError)
    const remote = JSON.parse((page.content as { text: string }[])[0]!.text)
    assert.deepEqual(result.task.outcome, control.task.outcome)
    assert.deepEqual(remote.task.outcome, control.task.outcome)
    assert.equal(result.task.status, state)
    assert.equal(remote.task.status, state)
    assert.equal(control.task.status, state)
    return control
  }
  return { cli, agree, owner, phone, device }
}

test('command line, task MCP and phone agree before and after a real file is installed and undone', async (t) => {
  const dir = temp(t),
    name = '广播单.md',
    path = resolve(dir, name)
  const body = '开播 14:32\n点歌 时光\n'
  writeFileSync(path, body)
  const updated = body.replace('14:32', '14:52')
  const { cli, agree } = await clients(t, (_, i) =>
    i === 0
      ? { tool: 'read_material', args: { source: '1' } }
      : i === 1
        ? { tool: 'write_document', args: { name, body: updated } }
        : { text: '请核对改动。' },
  )
  const item = await cli(3, 'send', '开播时间延后 20 分钟。', '--original', path, '--wait')
  const id = item.task.id,
    turn = item.turns[0].id,
    source = item.turns[0].originalId
  assert.equal((await agree(id, 3, 'partial')).task.outcome?.originals?.[0]?.stage, 'draft')
  for (const [operation, code, stage, text] of [
    ['apply', 0, 'applied', updated],
    ['undo', 3, 'undone', body],
  ] as const) {
    const preview = await cli(0, 'original-diff', id, turn, source)
    assert.equal(preview.operation, operation)
    assert.match(preview.patch, /14:52/)
    const commit = [
      'original-apply',
      id,
      turn,
      source,
      preview.token,
      '--request-id',
      'test-files-' + operation,
    ]
    const applied = await cli(0, ...commit)
    assert.equal(applied.record.state, 'saved')
    assert.equal((await cli(0, ...commit)).record.id, applied.record.id)
    assert.equal(readFileSync(path, 'utf8'), text)
    const after = await agree(id, code, code ? 'partial' : 'done')
    assert.equal(after.task.outcome?.originals?.[0]?.stage, stage)
  }
  await cli(0, 'original-accept', id, turn, source, '1')
  assert.equal(readFileSync(path, 'utf8'), body)
  assert.equal((await agree(id, 0, 'done')).task.outcome?.originals?.[0]?.stage, 'accepted')
})

test('skill inspection can run before a host exists, and its complete manifest can be installed with the CLI', async (t) => {
  const dir = resolve('examples/skills/screening')
  const manifest = await command(temp(t))(0, 'skill-inspect', dir)
  assert.ok(manifest.dependencies.runnable.includes('scripts/project.mjs'))
  assert.ok(manifest.documents.some((d: { path: string }) => d.path === 'timing.md'))
  const { cli } = await clients(t, () => ({ text: '就绪' }))
  const entry = await cli(0, 'skill-import', dir, '--skill', 'matinee')
  assert.equal(entry.id, 'matinee')
  assert.equal(entry.available, true)
  assert.equal(entry.version.length, 16)
})

for (const [mode, code, status] of [
  ['ready', 0, 'done'],
  ['queue', 3, 'pending'],
  ['link', 2, 'unconfirmed'],
] as const) {
  test(
    'one phone decision, one MCP write, identical results across three clients for ' + mode,
    async (t) => {
      const sheet = printJob(resolve(temp(t), 'press-job'), mode, 'CD-927')
      const versions = new Map<string, string>()
      const { owner, phone, device, cli, agree } = await clients(t, (_, i) => {
        if (i > 2) return { text: '下印流程已结束。' }
        const tool = i === 1 ? 'release' : 'sheet'
        return {
          tool: 'mcp_call',
          args: {
            server: 'pressroom',
            tool,
            version: versions.get(tool),
            parameters: JSON.stringify({ id: sheet.id, ...(i === 1 ? { edition: 4 } : {}) }),
          },
        }
      })
      await owner.manageExtensions({
        kind: 'connector',
        revision: (await owner.extensions()).revision,
        config: sheet.config,
      })
      const catalog = await owner.manageExtensions({ kind: 'list', id: 'pressroom' })
      for (const tool of catalog.tools!) versions.set(tool.name, tool.version)
      const first = await cli(3, 'send', '请核准 CD-927 后下印一次，查回印单。', '--wait')
      const id = first.task.id
      assert.equal(first.task.status, 'waiting')
      await cli(0, 'device-approval', device.id, 'pressroom', 'release', 'grant')
      const turn = (await phone.item(id)).turns[0]!
      const decision = turn.requests[0]!
      await phone.dispatch(
        envelope(await phone.home(), {
          kind: 'request.respond',
          taskId: id,
          turnId: turn.id,
          attempt: turn.attempt,
          requestId: decision.id,
          revision: decision.revision,
          answer: '允许一次',
        }),
      )
      await until(async () => !(await phone.item(id)).task.active)
      await cli(0, 'device-approval', device.id, 'pressroom', 'release', 'remove')
      await agree(id, code, status)
      assert.equal(
        sheet.read().progress,
        mode === 'ready' ? '已下印' : mode === 'queue' ? '排队' : '待印',
      )
      if (mode !== 'ready') {
        const [pending] = await cli(0, 'followups', id)
        assert.ok(pending)
        assert.equal(pending.state, 'waiting')
        if (mode === 'queue') {
          sheet.save({ progress: '已下印' })
          for (const v of [4, 4, 1])
            await cli(
              0,
              'event',
              id,
              pending.id,
              'pressroom',
              pending.subject,
              String(v),
              'record.changed',
            )
          await until(async () => (await phone.item(id)).task.status === 'done')
          await agree(id, 0, 'done')
          assert.equal(sheet.events().filter((e) => e.name === 'sheet').length, 3)
        }
      }
      assert.equal(sheet.events().filter((e) => e.name === 'release').length, 1)
    },
  )
}

test('CLI retry of a partial review only submits the omitted item', async (t) => {
  const source = resolve(temp(t), '河道说明.txt')
  writeFileSync(source, '入水点为小桥。登陆点在石滩。')
  const verdict = { verdict: 'passed', source: 'S1', quote: '入水点为小桥', claim: '', reason: '一致' }
  const { cli } = await clients(t, (_, i) => {
    if (!i) return { text: '入水点为小桥。' }
    if (i === 1) return { text: JSON.stringify({ item1: verdict }) }
    if (i === 2) return { text: '登陆点在石滩。' }
    return { text: JSON.stringify({ item1: { ...verdict, quote: '登陆点在石滩' } }) }
  })
  const item = await cli(
    1,
    'send',
    '请核对河道说明。①入水点？②登陆点？',
    '--file',
    source,
    '--review',
    '--wait',
  )
  const turn = item.turns[0]
  assert.equal(turn.review.items[1].status, 'inconclusive')
  const next = await cli(0, 'review-retry', item.task.id, turn.id, '--wait')
  assert.deepEqual(next.turns.at(-1).reviewScope, ['登陆点？'])
  assert.equal(next.turns.at(-1).review.status, 'passed')
})
