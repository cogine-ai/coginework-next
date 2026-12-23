// Crash only the isolated host that this process created. Keep the service
// ledger and the paired caller outside its process so they can detect replay.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { chatService } from '../test/fixtures/chat-service.ts'
import { startHost } from '../dist/host/server.js'
import { loadEndpoint } from '../dist/host/endpoint.js'
import { Client } from '../dist/protocol/client.js'
import { envelope } from '../dist/protocol/commands.js'

if (process.argv[2] === '--host' && process.send) {
  const [, , , root, url, model] = process.argv
  const host = await startHost({
    root,
    port: 0,
    modelEnv: { CW_OLLAMA: '0', CW_MODEL: model, CW_PROVIDERS: '', CW_BASE_URL: url },
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  })
  process.on('disconnect', () => void host.close())
  process.send({ url: host.url, remote: host.connectUrl })
} else {
  const out = resolve(process.env.CW_EVIDENCE ?? 'artifacts', 'resumption')
  mkdirSync(out, { recursive: true })
  for (const mode of ['read', 'decision', 'issued']) await check(mode, out)
}
async function check(mode, out) {
  const folder = mkdtempSync(join(tmpdir(), 'cw-resumption-'))
  const root = join(folder, 'profile'),
    path = join(folder, 'archive')
  const installation = 'b'.repeat(64)
  const gate = Promise.withResolvers()
  const id = 'XA-105'
  let version, child, ended, client, phone, ref
  let reads = 0
  const provider = await chatService((request, index) => {
    if (mode === 'read') {
      if (!index) return { tool: 'read_material', args: { source: '1' } }
      if (index === 1) return { text: '这段不应交付', beforeHeaders: gate.promise }
      if (index === 2) return { tool: 'read_material', args: { source: '2' } }
      return {
        text: JSON.stringify(request.messages).includes('NJ-74') ? '交接单号 NJ-74。' : '线索已丢失',
      }
    }
    if (mode === 'decision') {
      if (!index) return { tool: 'ask_user', args: { question: '采用哪一个采样点？' } }
      return {
        text: JSON.stringify(request.messages).includes('东站') ? '继续处理东站。' : '未收到回答',
      }
    }
    const query = () => {
      reads++
      return {
        tool: 'mcp_call',
        args: {
          server: 'shelf',
          tool: 'card',
          version: version.card,
          parameters: JSON.stringify({ id }),
        },
      }
    }
    if (!index) return query()
    if (index === 1)
      return {
        tool: 'mcp_call',
        args: {
          server: 'shelf',
          tool: 'file',
          version: version.file,
          parameters: JSON.stringify({ id, version: 41 }),
        },
      }
    if (reads < 2) return query()
    return { text: '已查到归档状态，本次投递的回执仍需核实。' }
  })
  async function start() {
    child = fork(fileURLToPath(import.meta.url), ['--host', root, provider.baseUrl, provider.model], {
      env: {
        PATH: process.env.PATH,
        HOME: folder,
        TMPDIR: tmpdir(),
        SystemRoot: process.env.SystemRoot,
      },
      silent: true,
    })
    child.stdout.resume()
    child.stderr.pipe(process.stderr)
    ended = once(child, 'exit')
    const [address] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(15000) }),
      ended.then(() => {
        throw Error('host failed')
      }),
    ])
    client = new Client(address.url, loadEndpoint(root).secret)
    phone = new Client(address.remote, installation)
  }
  async function stop(crash) {
    if (!child) return
    const timer = setTimeout(() => child.kill('SIGKILL'), 7000)
    try {
      if (crash) child.kill('SIGKILL')
      else if (child.connected) child.disconnect()
      const [code, signal] = await ended
      child = undefined
      if (crash) assert.equal(signal, 'SIGKILL')
      else assert.equal(code, 0)
    } finally {
      clearTimeout(timer)
    }
  }
  async function send(action, who = client) {
    return who.dispatch(envelope(await who.home(), action))
  }
  async function until(predicate) {
    const until = Date.now() + 17000
    while (Date.now() < until) {
      const item = await client.item(ref.taskId)
      if (predicate(item)) return item.turns[0]
      await delay(30)
    }
    throw Error('Timed out at ' + mode + ' ' + (await client.item(ref.taskId)).task.status)
  }
  const respond = (turn, answer, via) =>
    send(
      {
        kind: 'request.respond',
        taskId: ref.taskId,
        turnId: ref.turnId,
        requestId: turn.requests[0].id,
        answer,
        revision: turn.revision,
      },
      via,
    )
  try {
    await start()
    const { code } = await client.manage({ kind: 'invite', access: 'control' })
    const device = await phone.pair({ installation, code, label: '验收控制端' })
    await client.manage({ kind: 'approve', deviceId: device.id, access: 'control' })
    const files = []
    if (mode === 'read') {
      for (const [name, text] of [
        ['采样.txt', '下一份是 交班.txt'],
        ['交班.txt', '交接单号 NJ-74'],
      ])
        files.push((await client.upload(name, Buffer.from(text))).id)
    }
    if (mode === 'issued') {
      writeFileSync(
        path,
        JSON.stringify({ hold: id, rows: [{ id, phase: '登记', approved: true, version: 41 }] }),
      )
      const rule = (field, after = false) => ({
        tool: 'file',
        label: field,
        left: { read: 'card', field },
        op: 'eq',
        right: field === 'phase' ? { value: '归档' } : { argument: field },
        ...(after ? { after } : {}),
      })
      await client.manageExtensions({
        kind: 'connector',
        revision: (await client.extensions()).revision,
        config: {
          id: 'shelf',
          enabled: true,
          description: '验收用档案服务',
          transport: 'stdio',
          command: process.execPath,
          args: [resolve('test/fixtures/archive.mjs'), path],
          readOnly: ['card'],
          allow: ['card', 'file'],
          checks: [rule('id'), rule('version'), rule('id', true), rule('phase', true)],
          operations: [{ tool: 'file', keys: ['id'] }],
        },
      })
      const tools = (await client.manageExtensions({ kind: 'list', id: 'shelf' })).tools
      version = Object.fromEntries(tools.map((t) => [t.name, t.version]))
    }
    ref = await send({
      kind: 'task.start',
      text: {
        read: '请依次查这两份采样记录，告诉我交接单号',
        decision: '帮我确认本次的采样点',
        issued: '将 XA-105 归档，查询实际状态。',
      }[mode],
      agentId: 'default',
      files,
    })
    if (mode === 'read') await until(() => provider.calls.length === 2)
    else {
      const turn = await until((item) => item.task.status === 'waiting')
      if (mode === 'issued') {
        await respond(turn, '允许一次')
        await until(() => JSON.parse(readFileSync(path, 'utf8')).rows[0].phase === '归档')
      }
    }
    await stop(true)
    gate.resolve()
    await start()
    if (mode === 'decision') {
      const pending = (await phone.item(ref.taskId)).turns[0]
      assert.equal(pending.status, 'waiting')
      assert.equal(pending.requests.length, 1)
      await respond(pending, '东站', phone)
    }
    const turn = await until((item) => !item.task.active)
    const item = await phone.item(ref.taskId)
    assert.equal(item.turns.length, 1)
    assert.equal(item.turns[0].id, ref.turnId)
    assert.equal(turn.attempt, 1)
    assert.equal(turn.status, 'done', turn.error)
    assert.equal(turn.recovery?.mode, { read: 'resume', decision: 'waiting', issued: 'verify' }[mode])
    const record = {
      mode,
      calls: provider.calls.length,
      state: item.task.status,
      recovery: turn.recovery,
      steps: turn.steps.map((s) => s.name),
      reply: turn.reply,
    }
    if (mode === 'decision') {
      assert.equal(provider.calls.length, 2)
      assert.match(turn.reply, /东站/)
    }
    if (mode === 'read') {
      assert.deepEqual(
        turn.steps.map((s) => s.reading?.resource.name),
        ['采样.txt', '交班.txt'],
      )
      assert.equal(turn.recovery.completed, 1)
      assert.match(turn.reply, /NJ-74/)
    }
    if (mode === 'issued') {
      record.operations = readFileSync(path + '.events', 'utf8')
        .trim()
        .split('\n')
        .map((v) => JSON.parse(v)[0])
      record.receipts = turn.actions
      assert.deepEqual(record.operations, ['card', 'file', 'card'])
      assert.equal(turn.actions.length, 1)
      assert.equal(turn.actions[0].state, 'unknown')
      assert.equal(turn.actions[0].readback.status, 'matched')
      assert.equal(item.task.status, 'unconfirmed')
      assert.equal(turn.requests.length, 1)
    }
    writeFileSync(join(out, mode + '.json'), JSON.stringify(record, null, 2) + '\n')
    console.log('PASS', mode, record.recovery.mode, record.state)
  } finally {
    gate.resolve()
    await stop(false)
    await provider.close()
    rmSync(folder, { force: true, recursive: true, maxRetries: 3 })
  }
}
