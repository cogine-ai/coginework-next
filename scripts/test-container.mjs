import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { receipt as imageSample } from '../test/fixtures/receipt.ts'
import { checkStatic } from './check-static.mjs'
import { attributionFiles } from './package-contents.mjs'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/envelope.ts'
import { readWorkbook } from '../src/host/files/tables.ts'

const image = process.argv[2] ?? 'coginework-next:local'
const volume = 'cw-evidence-' + randomUUID()
function docker(...args) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 60000,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
const socket = createServer()
socket.listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port
socket.close()
await once(socket, 'close')
const url = 'http://127.0.0.1:' + port
let id
const cw = (...args) => JSON.parse(docker('exec', id, 'node', 'dist/host/main.js', ...args))
async function start() {
  id = docker(
    'run',
    '--pull=never',
    '-d',
    '--init',
    '-p',
    '127.0.0.1:' + port + ':4748',
    '--mount',
    'type=volume,source=' + volume + ',target=/data',
    '-e',
    'CW_CONNECT_URL=' + url,
    '-e',
    'CW_OFFLINE=1',
    image,
  )
  for (let i = 0; i < 100; i++) {
    const ready = await fetch(url + '/api/pair', { signal: AbortSignal.timeout(1000) }).catch(
      () => undefined,
    )
    if (ready?.ok) break
    await delay(100)
  }
  assert.equal((await fetch(url + '/api/home')).status, 401)
  console.log('Static HTTP', await checkStatic(url))
  assert.equal(docker('exec', id, 'id', '-un'), 'node')
  for (const file of attributionFiles) {
    assert.equal(docker('exec', id, 'cat', file), readFileSync(file, 'utf8').trim(), file)
  }
  assert.equal(
    docker('exec', id, 'node', '-p', 'typeof require("@napi-rs/canvas").createCanvas'),
    'function',
  )
}
function remove() {
  if (!id) return
  docker('stop', '-t', '15', id)
  docker('rm', id)
  id = undefined
}

assert.equal(docker('volume', 'create', volume), volume)
try {
  await start()
  const guest = new Client(url)
  const invite = cw('invite')
  assert.ok(invite.url.startsWith(url + '/#pair='))
  const installation = randomBytes(32).toString('hex')
  const device = await guest.pair({ code: invite.code, label: '端到端演练', installation })
  const remote = new Client(url, installation)
  assert.equal(device.state, 'pending')
  assert.equal(cw('devices').devices[0].check, device.check)
  await assert.rejects(remote.home(), (e) => e.status === 401)
  cw('approve', device.id)
  const home = await remote.home()
  assert.equal(home.access, 'control')
  assert.deepEqual(home.device, { id: device.id, label: '端到端演练' })
  cw('rename-device', device.id, '随行设备')
  assert.equal((await remote.home()).device.label, '随行设备')
  await assert.rejects(remote.connections(), (e) => [403, 404].includes(e.status))
  const ref = await remote.upload('源文件.csv', readFileSync('examples/materials/orders.csv'))
  const photo = await remote.upload('ocr.png', imageSample())
  const ocr = await remote.preview(photo.id)
  assert.equal(ocr.kind, 'text')
  assert.match(ocr.text, /3718/)
  console.log('Offline OCR in the production image:', ocr.text)
  const sample = await remote.sample()
  assert.equal(sample.hash, ref.hash)
  console.log('The non-root host can open the bundled starter table')
  const cmd = envelope(home, {
    kind: 'task.start',
    agentId: 'default',
    text: '/表格 华东',
    files: [ref.id],
    required: 'workbook',
  })
  const receipt = await remote.dispatch(cmd)
  const detail = cw('wait', receipt.taskId, '--timeout', '20')
  const target = detail.turns[0].verified
  assert.ok(target)
  assert.equal(readWorkbook(await remote.download(target.resourceId))[8][5], '2350')
  console.log('Paired through the sole published port and read the verified Linux workbook')
  remove()
  await start()
  const restored = await remote.home()
  assert.equal(restored.hostId, home.hostId)
  assert.deepEqual(await remote.dispatch(cmd), receipt)
  const copy = await remote.item(receipt.taskId)
  assert.equal(copy.turns.length, 1)
  assert.equal(copy.turns[0].verified.hash, target.hash)
  cw('pause')
  await assert.rejects(remote.home(), (e) => e.status === 401)
  cw('resume')
  assert.equal((await remote.home()).tasks.length, 1)
  assert.equal((await remote.home()).device.label, '随行设备')
  cw('revoke', device.id)
  await assert.rejects(remote.download(target.resourceId), (e) => e.status === 401)
  console.log(
    'Recreated the container on its volume. One original task, same receipt, pause and revoke passed',
  )
} finally {
  remove()
  docker('volume', 'rm', volume)
}
