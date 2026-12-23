import test from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { catalogFor } from '../src/host/runtime/models.ts'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { temp, until } from './helpers.ts'
import { envelope } from '../src/protocol/commands.ts'
import { readWorkbook } from '../src/host/files/tables.ts'
import type { Invitation } from '../src/protocol/connect.ts'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

test('real HTTP host, two-step pairing and revocation, workstation keeps working after disconnect', async (t) => {
  const folder = temp(t)
  const options = {
    root: folder,
    port: 0,
    catalog: catalogFor(createModels()),
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  }
  let host = await startHost(options)
  try {
    const local = new Client(host.url, host.secret)
    const remoteUrl = host.connectUrl!
    const home = await local.home()
    if (process.platform !== 'win32')
      assert.equal(statSync(join(folder, 'endpoint.json')).mode & 0o777, 0o600)
    assert.equal((await fetch(host.url + '/api/home')).status, 401)
    assert.equal(
      (await fetch(remoteUrl + '/api/home', { headers: { authorization: 'Bearer ' + host.secret } }))
        .status,
      401,
    )
    const invite = (await local.manage({ kind: 'invite', access: 'control' })) as Invitation
    const devices = ['a', 'b'].map((x) => new Client(remoteUrl, x.repeat(64)))
    const claims = await Promise.allSettled(
      devices.map((client, i) =>
        client.pair({
          label: '设备 ' + i,
          installation: (i ? 'b' : 'a').repeat(64),
          code: invite.code,
        }),
      ),
    )
    assert.equal(claims.filter((r) => r.status === 'fulfilled').length, 1)
    const index = claims.findIndex((r) => r.status === 'fulfilled')
    const device = devices[index]!
    const pending = await device.pairStatus()
    assert.ok(pending.state === 'pending')
    await assert.rejects(device.home())
    await local.manage({ kind: 'approve', access: 'control', deviceId: pending.device.id })
    assert.equal((await device.home()).access, 'control')
    await assert.rejects(device.findFiles(['unknown'], 'orders'), { status: 403 })
    const file = await device.upload('orders.csv', readFileSync('examples/materials/orders.csv'))
    const cmd = envelope(home, {
      kind: 'task.start',
      agentId: 'default',
      text: '/表格 华东',
      files: [file.id],
    })
    const receipts = await Promise.all([device.dispatch(cmd), device.dispatch(cmd)])
    const id = receipts[0]!.taskId!
    assert.deepEqual(receipts[0], receipts[1])
    await local.manage({ kind: 'revoke', deviceId: pending.device.id })
    await assert.rejects(device.dispatch(cmd))
    await until(async () => (await local.item(id)).task.status === 'done', 'work after revoke')
    const result = await local.item(id)
    const artifact = result.artifacts[0]!.editions[0]!.resource
    assert.equal(readWorkbook(await local.download(artifact.id))[8]?.[5], '2350')
    assert.equal((await local.home()).tasks.length, 1)
    const before = host.url
    await host.close()
    host = await startHost({ ...options, remote: undefined })
    const reopened = new Client(host.url, host.secret)
    assert.equal((await reopened.item(id)).turns[0]!.reply, result.turns[0]!.reply)
    assert.ok(before && host.url)
    assert.equal(host.connectUrl, undefined)
  } finally {
    await host.close()
  }
})

test('owner can bind exactly one listed interface for a temporary direct connection', async (t) => {
  const host = await startHost({
    root: temp(t),
    port: 0,
    catalog: catalogFor(createModels()),
    interfaces: () => [{ name: 'Test loopback', address: '127.0.0.1' }],
  })
  t.after(() => host.close())
  const owner = new Client(host.url, host.secret)
  assert.equal(host.connectUrl, undefined)
  assert.deepEqual((await owner.connections()).networks, [
    { name: 'Test loopback', address: '127.0.0.1' },
  ])
  await assert.rejects(() => owner.lan('0.0.0.0'), /本机网络/)
  const [first, second] = await Promise.all([owner.lan('127.0.0.1'), owner.lan('127.0.0.1')])
  assert.equal(first.address, second.address)
  assert.equal(first.temporary, true)
  const remote = new Client(first.address!)
  await assert.rejects(() => remote.home(), /配对/)
  const invite = (await owner.manage({ kind: 'invite', access: 'control' })) as Invitation
  const installation = 'a'.repeat(64)
  const phone = await remote.pair({ code: invite.code, installation, label: 'Phone' })
  await owner.manage({ kind: 'approve', deviceId: phone.id, access: 'control' })
  const controller = new Client(first.address!, installation)
  assert.equal((await controller.home()).access, 'control')
  await assert.rejects(() => controller.lan(null))
  await owner.lan(null)
  assert.equal(host.connectUrl, undefined)
  await assert.rejects(() => controller.home())
  assert.equal((await owner.home()).access, 'owner')
  const restarted = await owner.lan('127.0.0.1')
  assert.equal((await new Client(restarted.address!, installation).home()).access, 'control')
  await owner.manage({ kind: 'revoke', deviceId: phone.id })
  await assert.rejects(() => new Client(restarted.address!, installation).home(), /配对/)
})

test('pending devices wait for their own status and catch an approval that raced the request', async (t) => {
  const host = await startHost({
    root: temp(t),
    port: 0,
    catalog: catalogFor(createModels()),
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  })
  t.after(() => host.close())
  const owner = new Client(host.url, host.secret)
  const prior = (await owner.home()).devicesRevision
  const device = new Client(host.connectUrl!, '5'.repeat(64))
  const invite = (await owner.manage({ kind: 'invite', access: 'control' })) as Invitation
  const pair = await device.pair({
    label: '等候的手机',
    installation: '5'.repeat(64),
    code: invite.code,
  })
  const request = () => device.pairStatus('pending', AbortSignal.timeout(2500))
  const change = request()
  try {
    const current = await owner.home()
    assert.notEqual(current.devicesRevision, prior)
    // Start unrelated work before approval. A new task is not a pairing answer.
    await owner.dispatch(
      envelope(current, { kind: 'task.start', agentId: 'default', text: '/笔记 无关操作' }),
    )
    await owner.manage({ kind: 'invite', access: 'view' })
    await owner.manage({ kind: 'approve', deviceId: pair.id, access: 'control' })
    assert.equal((await change).state, 'active')
    assert.equal((await request()).state, 'active')
    assert.equal((await device.home()).devicesRevision, undefined)
    await owner.manage({ kind: 'pause', paused: true })
    const cancel = new AbortController()
    const waiting = device.pairStatus('paused', cancel.signal)
    await owner.connections()
    cancel.abort()
    await assert.rejects(waiting, { name: 'AbortError' })
    const resume = device.pairStatus('paused', AbortSignal.timeout(2500))
    await owner.manage({ kind: 'pause', paused: false })
    assert.equal((await resume).state, 'active')
  } finally {
    await change.catch(() => {})
  }
})
