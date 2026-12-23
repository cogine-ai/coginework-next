// Exercise the built distribution with a new home and a working directory outside the checkout.
import assert from 'node:assert/strict'
import { checkStatic } from './check-static.mjs'
import { execFileSync, fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sampleBackup } from '../test/fixtures/backup.ts'
import { readWorkbook } from '../dist/host/files/tables.js'

let initialAssets
const entry = fileURLToPath(new URL('../dist/host/main.js', import.meta.url))
const orders = fileURLToPath(new URL('../examples/materials/orders.csv', import.meta.url))
const out = resolve(process.env.CW_EVIDENCE || 'artifacts', 'lifecycle')
mkdirSync(out, { recursive: true })
const cwd = mkdtempSync(join(tmpdir(), 'cw-start-'))
const first = join(cwd, 'first')
const legacy = join(cwd, 'old.zip')
const archive = join(cwd, 'portable')
const next = join(cwd, 'restored')
const env = {
  CW_OFFLINE: '1',
  HOME: cwd,
  USERPROFILE: cwd,
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: cwd,
  TMPDIR: cwd,
  TMP: cwd,
}
function cli(home, ...args) {
  const output = execFileSync(process.execPath, [entry, '--home', home, ...args], {
    cwd,
    env,
    timeout: 20000,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  })
  return args[0] === 'download' ? output.trimEnd() : JSON.parse(output)
}
async function serve(home, run) {
  const child = fork(entry, ['serve', '--home', home, '--port', '0'], {
    cwd,
    env: { ...env, CW_DESKTOP_HOST: '1' },
    silent: true,
  })
  const done = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  child.stderr.pipe(process.stderr)
  child.stdout.resume()
  const timer = setTimeout(() => child.kill('SIGKILL'), 45000)
  try {
    const { url, type, message } = await new Promise((resolve, reject) => {
      child.once('message', resolve)
      child.once('error', reject)
      done.then(() => reject(Error('host stopped before ready')))
    })
    assert.equal(type, 'ready', message)
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /CogineWork/)
    const src = html.match(/<script[^>]+src="([^"]+)"/)?.[1]
    assert.ok(src)
    const script = await fetch(new URL(src, url))
    assert.match(script.headers.get('content-type'), /javascript/)
    assert.ok((await script.text()).length > 100)
    initialAssets = await checkStatic(url)
    const host = cli(home, 'status')
    assert.equal(host.url, url)
    assert.equal(host.preferred, 'workbench')
    return run(host)
  } finally {
    if (child.connected) child.disconnect()
    const { code, signal } = await done
    clearTimeout(timer)
    assert.equal(code, 0, signal ?? 'host shutdown')
    assert.equal(existsSync(join(home, 'endpoint.json')), false)
  }
}
try {
  writeFileSync(legacy, sampleBackup(join(cwd, 'original')))
  const importing = ['import', legacy, '--source', 'desk', '--space', 'personal']
  const preview = cli(first, ...importing)
  assert.equal(preview.mode, 'preview')
  assert.equal(preview.attachments.inputs, 1)
  assert.equal(preview.attachments.outputs, 1)
  assert.equal(existsSync(first), false)
  const applied = cli(first, ...importing, '--apply')
  assert.deepEqual(applied.mapping, preview.mapping)
  const again = cli(first, ...importing, '--apply')
  assert.equal(again.unchanged, preview.mapping.length)
  rmSync(legacy)
  rmSync(join(cwd, 'original'), { recursive: true })
  const item = await serve(first, (host) => {
    const send = [
      'send',
      '/表格 华东',
      '--file',
      orders,
      '--require',
      'workbook',
      '--request-id',
      'sample-release-01',
      '--wait',
    ]
    const initial = cli(first, ...send)
    const turn = initial.turns[0]
    assert.equal(turn.status, 'done')
    assert.match(turn.reply, /2,350\.00/)
    assert.equal(cli(first, ...send).turns[0].id, turn.id)
    assert.throws(() => cli(first, 'backup', archive))
    assert.ok(!existsSync(archive))
    return { host, turn, task: initial.task.id }
  })
  const before = cli(first, 'doctor')
  const copy = cli(first, 'backup', archive)
  const restored = cli(next, 'restore', archive)
  assert.equal(restored.space, before.space)
  assert.ok(restored.generation > before.generation)
  assert.equal(cli(next, 'doctor').files, before.files)
  const reopened = await serve(next, (host) => {
    assert.notEqual(host.hostId, item.host.hostId)
    assert.equal(host.spaceId, item.host.spaceId)
    const read = cli(next, 'wait', item.task, '--turn', item.turn.id)
    const record = read.turns[0].verified
    assert.deepEqual(record, item.turn.verified)
    const to = join(cwd, 'read-back.xlsx')
    assert.equal(cli(next, 'download', record.resourceId, to), to)
    assert.throws(() => cli(next, 'download', record.resourceId, to))
    const bytes = readFileSync(to)
    const hash = createHash('sha256').update(bytes).digest('hex')
    assert.equal(hash, record.hash)
    assert.equal(readWorkbook(bytes)[8][5], '2350')
    writeFileSync(join(out, 'restored.xlsx'), bytes)
    const tasks = cli(next, 'tasks', '华东')
    assert.ok(tasks.tasks.some((t) => t.id === item.task))
    return { file: record.name, hash, total: 2350 }
  })
  const result = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    preview: preview.added,
    linked: preview.attachments,
    unchanged: again.unchanged,
    files: copy.files,
    initialAssets,
    changedHost: true,
    generations: [before.generation, restored.generation],
    reopened,
  }
  writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(result)
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
}
