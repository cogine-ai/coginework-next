import test from 'node:test'
import assert from 'node:assert/strict'
import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chatService } from './fixtures/chat-service.ts'
import { loadEndpoint } from '../src/host/endpoint.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import { temp, until } from './helpers.ts'

for (const file of ['route.csv', 'route.txt', 'reverted.csv', 'inline.tsv'])
  test('restart rechecks a changed source before the first resumed request · ' + file, async (t) => {
    const dir = temp(t),
      root = temp(t),
      path = join(dir, file),
      original = join(dir, 'load.md')
    const twice = file === 'reverted.csv',
      inline = file === 'inline.tsv'
    const target = twice ? 'NM-019' : 'UW-603'
    writeFileSync(path, inline ? '车次\t分区\n781\tNM-019\n' : '车次,分区\n781,NM-019\n')
    writeFileSync(original, '仓库分区 待定\n')
    const gate = Promise.withResolvers<void>()
    const model = await chatService((req, i) => {
      if (!i)
        return inline
          ? { tool: 'workspace_files', args: {} }
          : { tool: 'read_material', args: { source: file } }
      if (i === 1) return { text: '不会送达', beforeHeaders: gate.promise }
      if (i === 2) return { tool: 'ask_user', args: { question: '请确认件数' } }
      if (i === 3) return { tool: 'read_material', args: { source: 'load.md' } }
      if (
        i === 4 &&
        JSON.stringify(req.messages).includes('十二箱') &&
        JSON.stringify(req.messages).includes(target)
      )
        return {
          tool: 'write_document',
          args: { name: 'load.md', target: 'load.md', body: '仓库分区 ' + target + ' 十二箱' },
        }
      return { text: '等待主机核对。' }
    })
    let child: ChildProcess | undefined
    const stop = async (crash = false) => {
      if (!child || child.exitCode !== null || child.signalCode) return
      const result = once(child, 'exit')
      const timer = setTimeout(() => child?.kill('SIGKILL'), 6000)
      try {
        if (crash) child.kill('SIGKILL')
        else child.disconnect()
        const [code, signal] = await result
        child = undefined
        if (crash) assert.equal(signal, 'SIGKILL')
        else assert.equal(code, 0)
      } finally {
        clearTimeout(timer)
      }
    }
    t.after(async () => {
      gate.resolve()
      await stop()
      await model.close()
    })
    const installation = '3'.repeat(64)
    async function start() {
      child = fork(
        new URL('./fixtures/reopen.ts', import.meta.url),
        [root, model.baseUrl, model.model],
        {
          execArgv: [],
          env: {
            HOME: root,
            PATH: process.env.PATH,
            TMPDIR: process.env.TMPDIR,
            SystemRoot: process.env.SystemRoot,
          },
        },
      )
      const [host] = await once(child, 'message', { signal: AbortSignal.timeout(12000) })
      return {
        client: new Client(host.url, loadEndpoint(root).secret),
        phone: new Client(host.remote, installation),
      }
    }
    const initial = await start()
    const invitation = await initial.client.manage({ kind: 'invite', access: 'control' })
    assert.ok('code' in invitation)
    const code = invitation.code
    const device = await initial.phone.pair({ installation, code, label: '复核手机' })
    await initial.client.manage({ kind: 'approve', deviceId: device.id, access: 'control' })
    const folder = await initial.client.addRoot(dir)
    const files = inline ? [(await initial.client.capture(folder.id, file)).id] : []
    const { taskId: id, turnId: ticket } = await initial.client.dispatch(
      envelope(await initial.client.home(), {
        kind: 'task.start',
        agentId: 'default',
        roots: [folder.id],
        files,
        text: '按 ' + file + ' 最新的 781 分区和我确认的件数写回 load.md 原件。',
      }),
    )
    const taskId = id!,
      turnId = ticket!
    await until(() => model.calls.length === 2, 'provider waiting')
    await stop(true)
    gate.resolve()
    writeFileSync(path, inline ? '车次\t分区\n781\tUW-603\n' : '车次,分区\n781,UW-603\n')
    let { client, phone } = await start()
    const turn = await until(async () => {
      const item = await phone.item(taskId)
      return item.task.status === 'waiting' && item.turns[0]
    }, 'paired question')
    const resumed = JSON.stringify(model.calls[2]?.messages)
    assert.match(resumed, /UW-603/)
    assert.doesNotMatch(resumed, /NM-019/)
    assert.equal(turn.id, turnId)
    assert.equal(turn.recovery?.refreshed?.length, 1)
    if (twice) {
      await stop(true)
      writeFileSync(path, '车次,分区\n781,NM-019\n')
      ;({ client, phone } = await start())
      const active = await until(async () => {
        const item = await phone.item(taskId)
        return item.task.status === 'waiting' && item.turns[0]
      })
      assert.equal(active.requests[0]?.id, turn.requests[0]?.id)
      assert.equal(active.recovery?.refreshed?.length, 1)
      assert.match(active.recovery!.refreshed![0]!.note, /NM-019/)
    }
    await phone.dispatch(
      envelope(await phone.home(), {
        kind: 'request.respond',
        taskId,
        turnId,
        revision: turn.revision,
        requestId: turn.requests[0]!.id,
        answer: '十二箱',
      }),
    )
    const job = await until(async () => {
      const item = await phone.item(taskId)
      return !item.task.active && item.turns[0]
    })
    if (twice) {
      assert.match(JSON.stringify(model.calls[3]!.messages), /NM-019/)
      assert.doesNotMatch(JSON.stringify(model.calls[3]!.messages), /UW-603/)
    }
    assert.equal(job.outcome?.state, 'partial')
    assert.equal(job.originals?.[0]?.stage, 'draft', JSON.stringify(job))
    const sourceId = job.originals![0]!.source!.id
    const diff = await client.previewOriginal(taskId, turnId, sourceId)
    const action = { kind: 'original.commit', taskId, turnId, sourceId, preview: diff.token } as const
    await assert.rejects(phone.dispatch(envelope(await phone.home(), action)))
    await client.dispatch(envelope(await client.home(), action))
    await until(
      async () => (await phone.item(taskId)).task.outcome?.state === 'delivered',
      'receipt reaches paired device',
    )
    assert.equal(readFileSync(original, 'utf8'), '仓库分区 ' + target + ' 十二箱\n')
  })
