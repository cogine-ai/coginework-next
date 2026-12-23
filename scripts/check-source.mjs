// Uses two temporary host processes, sequentially. It imports no project code into this process.
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join, resolve, dirname, delimiter } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { unzipSync } from 'fflate'

const checkout = resolve(process.argv[2] ?? '.')
const main = join(checkout, 'dist/host/main.js')
if (!(await stat(main).catch(() => undefined))?.isFile()) {
  throw Error('Run npm ci --ignore-scripts and npm run build in the source checkout first.')
}
const run = promisify(execFile)
const dir = await mkdtemp(join(tmpdir(), 'cw-first-run-'))
const data = join(dir, 'space')
const marker = join(data, 'endpoint.json')
const exists = (file) =>
  stat(file).then(
    () => true,
    () => false,
  )
const env = {
  PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
  HOME: dir,
  USERPROFILE: dir,
  TEMP: dir,
  TMP: dir,
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, CW_DESKTOP_HOST: '1' } : {}),
  XDG_CONFIG_HOME: join(dir, 'config'),
  XDG_DATA_HOME: join(dir, 'data'),
  XDG_CACHE_HOME: join(dir, 'cache'),
  TMPDIR: dir,
  CW_HOME: data,
  CW_OFFLINE: '1',
  LANG: 'en_US.UTF-8',
}
const cli = async (...args) =>
  (
    await run(process.execPath, [main, ...args], {
      cwd: dir,
      env,
      timeout: 25000,
      maxBuffer: 4 * 1024 * 1024,
    })
  ).stdout
const ask = async (...args) => JSON.parse(await cli(...args))
const result = { node: process.version, offline: true, boots: [], artifact: null }
const timeout = async (p, ms) => {
  let timer
  try {
    return await Promise.race([
      p,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Host shutdown timed out')), ms)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
let live
async function host(action) {
  assert.equal(await exists(marker), false)
  const obs = {}
  const started = Date.now()
  const child = spawn(process.execPath, [main, 'serve', '--port', '0'], {
    cwd: dir,
    env,
    stdio:
      process.platform === 'win32'
        ? ['ignore', 'ignore', 'inherit', 'ipc']
        : ['ignore', 'ignore', 'inherit'],
  })
  live = child
  const closed = new Promise((ok, fail) => {
    child.once('error', fail)
    child.once('exit', (code, signal) => ok({ code, signal }))
  })
  result.boots.push(obs)
  try {
    while (!(await exists(marker))) {
      assert(
        child.exitCode === null && child.signalCode === null && Date.now() - started < 30000,
        'Host did not start',
      )
      await delay(35)
    }
    const status = await ask('status')
    assert.equal(status.preferred, 'workbench')
    const url = new URL(status.url)
    assert.equal(url.hostname, '127.0.0.1')
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
    assert(response.ok && (await response.text()).includes('<html'))
    obs.homeAndWebReadyMs = Date.now() - started
    if (result.boots.length === 1) {
      // Check the same links a reader sees, and the independently downloaded extension.
      const download = async (file) => {
        const res = await fetch(new URL(file, url), {
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        })
        assert.equal(res.status, 200, file)
        return Buffer.from(await res.arrayBuffer())
      }
      const extension = unzipSync(await download('coginework-browser.zip'))
      for (const file of ['LICENSE', 'NOTICE']) {
        const original = await readFile(join(checkout, file))
        assert(original.length > 0)
        assert(original.equals(await download(file + '.txt')), file + ' in the workbench')
        assert(extension[file] && original.equals(extension[file]), file + ' in the browser extension')
      }
      assert.match(
        (await download('third-party.txt')).toString(),
        /^CogineWork Next · Web dependencies/,
      )
      obs.licenseFilesMatch = true
    }
    await action(obs)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') child.send('close')
      else {
        child.kill('SIGINT')
        child.kill('SIGTERM')
      }
    }
    const { code, signal } = await timeout(closed, 15000)
    live = undefined
    obs.cleanShutdown = code === 0 && signal === null && !(await exists(marker))
    assert(obs.cleanShutdown, 'Host left an endpoint marker or exited abnormally')
  }
}
try {
  const sentence = '雨后巡检，河湾木栈道已清理，次日复查第三段。'
  const args = [
    'send',
    '/笔记 巡检交班\n' + sentence,
    '--require',
    'document',
    '--request-id',
    'next-field-note',
    '--wait',
  ]
  let original, method
  await host(async (obs) => {
    const first = await ask(...args)
    assert.equal(first.task.status, 'done')
    const t = first.turns.at(-1)
    const again = await ask(...args)
    assert.equal(again.task.id, first.task.id)
    assert.equal(again.turns.length, 1)
    assert.equal(again.turns[0].id, t.id)
    obs.retryPreservedOneTurn = true
    original = { task: first.task.id, turn: t.id, ref: t.verified }
    assert(original.ref?.resourceId)
    const example = join(checkout, 'examples', 'dispatch')
    const imported = await ask('method-import', example)
    method = imported.entityId
    assert(method)
    const trial = await ask('method-example', method, '--wait')
    const checks = trial.turns.at(-1)?.example?.results
    assert.equal(trial.task.status, 'done')
    assert.equal(checks?.length, 2)
    assert(checks.every((r) => r.passed))
    obs.example = checks.map((c) => c.text)
    // A separate directory and a new import must not borrow users or files.
    const exported = join(dir, 'shared')
    await ask('method-export', method, exported)
    const inspected = await ask('method-inspect', exported)
    assert.equal(inspected.guide.name, '分拣交接')
    obs.portable = true
  })
  await host(async (obs) => {
    const fresh = await ask('method-example', method, '--wait')
    assert.equal(fresh.task.status, 'done')
    assert(fresh.turns.at(-1).example.results.every((r) => r.passed))
    const reused = await ask(
      'send',
      '/统计',
      '--method',
      method,
      '--file',
      join(checkout, 'examples', 'dispatch-next.csv'),
      '--model',
      'workbench',
      '--require',
      'workbook',
      '--wait',
    )
    assert.equal(reused.task.status, 'done')
    const ref = reused.turns.at(-1)?.verified
    assert(ref?.resourceId, 'Expected a new, verified workbook')
    const book = join(dir, 'next.xlsx')
    await cli('download', ref.resourceId, book)
    const workbook = await readFile(book)
    assert.equal(createHash('sha256').update(workbook).digest('hex'), ref.hash)
    const sheets = unzipSync(workbook)
    assert(sheets['xl/worksheets/sheet1.xml'])
    obs.reusedMethod = ref.name
    const reopened = await ask('show', original.task)
    assert.equal(reopened.turns[0].id, original.turn)
    assert.equal(reopened.turns[0].verified.hash, original.ref.hash)
    const target = join(dir, 'copy.md')
    await cli('download', original.ref.resourceId, target)
    const bytes = await readFile(target)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    assert.equal(sha256, original.ref.hash)
    assert(bytes.toString('utf8').includes(sentence))
    obs.reopenedAndDownloaded = true
    result.artifact = { name: original.ref.name, sha256, content: true }
  })
  console.log(JSON.stringify(result, null, 2))
} finally {
  if (live?.exitCode === null && live.signalCode === null) {
    const child = live
    const stopped = new Promise((done) => child.once('exit', done))
    child.kill('SIGKILL')
    await timeout(stopped, 5000)
  }
  await rm(dir, { recursive: true, force: true })
}
