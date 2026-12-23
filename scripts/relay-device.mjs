/** Executed inside the client-only Docker network. No bundled home or owner credentials. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Client } from '../dist/protocol/client.js'
import { envelope } from '../dist/protocol/envelope.js'
import { readWorkbook } from '../dist/host/files/tables.js'

const input = JSON.parse(readFileSync(0, 'utf8'))
const { mode, origin, installation } = input
const remote = new Client(origin, installation)
const headers = { authorization: 'Bearer ' + installation }
async function run() {
  if (mode === 'isolated') {
    await assert.rejects(
      fetch('http://' + input.address + ':4747/api/home', { signal: AbortSignal.timeout(1500) }),
    )
    await assert.rejects(
      fetch('https://' + input.address + ':4748/api/pair', { signal: AbortSignal.timeout(1500) }),
      (e) =>
        e.name === 'TimeoutError' ||
        ['ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'EHOSTDOWN'].includes(e.cause?.code),
    )
    return true
  }
  if (mode === 'offline') {
    await assert.rejects(fetch(origin + '/api/pair', { signal: AbortSignal.timeout(1200) }))
    return true
  }
  if (mode === 'ready') {
    return fetch(origin + '/api/pair', { signal: AbortSignal.timeout(1300) })
      .then((r) => r.status === 200)
      .catch(() => false)
  }
  if (mode === 'pair') {
    assert.match(await (await fetch(origin)).text(), /CogineWork/)
    await assert.rejects(remote.home(), (e) => e.status === 401)
    const device = await remote.pair({ code: input.code, installation, label: '另一张网络' })
    assert.equal(device.state, 'pending')
    await assert.rejects(remote.home(), (e) => e.status === 401)
    return device
  }
  if (mode === 'send') {
    const home = await remote.home()
    assert.equal(home.access, 'control')
    assert.equal(home.device.id, input.deviceId)
    await assert.rejects(remote.connections(), (e) => e.status === 403 || e.status === 404)
    await assert.rejects(remote.checkConnect(), (e) => e.status === 403 || e.status === 404)
    const file = await remote.upload('区域流水.csv', readFileSync('examples/materials/orders.csv'))
    const command = envelope(home, {
      kind: 'task.start',
      agentId: 'default',
      text: '/表格 华东',
      files: [file.id],
      required: 'workbook',
    })
    const controller = new AbortController()
    const events = await fetch(origin + '/api/events?cursor=' + home.cursor, {
      headers,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
    })
    try {
      assert.equal(events.status, 200)
      const receipt = await remote.dispatch(command)
      const id = receipt.taskId
      let log = ''
      for await (const block of events.body) {
        log += Buffer.from(block).toString()
        if (log.includes(id)) break
      }
      assert.ok(log.includes(id))
      return { receipt, command }
    } finally {
      controller.abort()
    }
  }
  if (mode === 'resume') {
    assert.deepEqual(await remote.dispatch(input.command), input.receipt)
    const item = await remote.item(input.receipt.taskId)
    assert.equal(item.turns.length, 1)
    const target = item.turns[0].verified
    assert.ok(target)
    const workbook = await remote.download(target.resourceId)
    const net = readWorkbook(workbook)[8][5]
    assert.equal(net, '2350')
    return { net, turns: item.turns.length, resourceId: target.resourceId }
  }
  if (mode === 'denied') {
    await assert.rejects(remote.home(), (e) => e.status === 401)
    await assert.rejects(remote.download(input.resourceId), (e) => e.status === 401)
    return true
  }
  throw new Error('Unknown device operation')
}
console.log(JSON.stringify(await run()))
