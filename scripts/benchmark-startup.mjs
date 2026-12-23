// Real subprocesses, empty data directory per launch and cold browser contexts.
// OS caches and the Chrome process are warm. This does not time Electron launch.
import { chromium } from '@playwright/test'
import { execFileSync, fork } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { cpus, loadavg, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { createHash } from 'node:crypto'

const samples = Number(process.env.CW_BOOT_SAMPLES || 100)
const browserCheck = !process.argv.includes('--host-only')
assert.ok(Number.isSafeInteger(samples) && samples >= 1 && samples <= 1000)
const warm = Math.min(10, Math.ceil(samples / 10))
const out = resolve(process.env.CW_EVIDENCE ?? 'artifacts', 'performance')
const builds = [['new', resolve('dist')]]
if (process.env.CW_BASELINE_DIST) builds.push(['base', resolve(process.env.CW_BASELINE_DIST)])
for (const [, dist] of builds) assert.ok(existsSync(join(dist, 'host/main.js')))
mkdirSync(out, { recursive: true })
const record = {
  timestamp: new Date().toISOString(),
  node: process.version,
  arch: process.arch,
  platform: process.platform,
  cpu: cpus()[0]?.model,
  logical: cpus().length,
  samples,
  warm,
  browserCheck,
  loadBefore: loadavg(),
  browser: undefined,
  processes:
    'separate node, empty work directory, offline, warm system cache, browser contexts recreated',
  builds: builds.map(([id, dist]) => ({
    id,
    mainHash: createHash('sha256')
      .update(readFileSync(join(dist, 'host/main.js')))
      .digest('hex'),
  })),
  raw: [],
  failures: [],
  summary: {},
}
let browser
function cli(entry, root, env, command) {
  return execFileSync(process.execPath, [entry, '--home', root, command], {
    env,
    cwd: env.HOME,
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}
const now = () => performance.now()
const elapsed = (start) => Math.round((now() - start) * 1000) / 1000
async function onceThrough(id, dist, index, order) {
  const scope = mkdtempSync(join(tmpdir(), 'cw-launch-'))
  const root = join(scope, 'workspace')
  const env = {
    HOME: scope,
    TEMP: scope,
    TMPDIR: scope,
    TMP: scope,
    USERPROFILE: scope,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    CW_OFFLINE: '1',
    CW_DESKTOP_HOST: '1',
  }
  const entry = join(dist, 'host/main.js')
  const row = { id, index, order }
  let host,
    context,
    exited,
    logs = ''
  try {
    const started = now()
    assert.match(cli(entry, root, env, 'help'), /cw serve/)
    row.help = elapsed(started)
    if (browser) {
      context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 820 } })
    }
    const page = await context?.newPage()
    const before = now()
    host = fork(entry, ['serve', '--home', root, '--port', '0'], {
      cwd: scope,
      env,
      silent: true,
      execArgv: [],
    })
    exited = once(host, 'exit')
    host.stdout.resume()
    host.stderr.on('data', (d) => {
      logs = (logs + d).slice(-1500)
    })
    const [ready] = await Promise.race([
      once(host, 'message', { signal: AbortSignal.timeout(12000) }),
      exited,
    ])
    assert.equal(ready?.type, 'ready', ready?.message ?? logs)
    row.host = elapsed(before)
    if (page) {
      const nav = now()
      await page.goto(ready.url, { waitUntil: 'commit', timeout: 10000 })
      // Verify the actual controlled input accepts and retains a user change.
      await page.waitForFunction(
        () => !!document.querySelector('textarea[aria-label="工作要求"]:not(:disabled)'),
        undefined,
        { timeout: 8000 },
      )
      const marker = 'CW' + index + '-' + order
      const request = '/提醒 ' + marker
      await page.getByLabel('工作要求', { exact: true }).fill(request)
      assert.equal(await page.getByLabel('工作要求', { exact: true }).inputValue(), request)
      row.input = elapsed(nav)
      row.bootToInput = elapsed(before)
      const send = now()
      await page.getByLabel('工作要求', { exact: true }).press('Enter')
      await page.waitForFunction(
        (expect) =>
          [...document.querySelectorAll('.answer')].some(
            (e) => e.getBoundingClientRect().height > 0 && e.innerText.includes(expect),
          ),
        marker,
        { timeout: 8000 },
      )
      row.toReply = elapsed(send)
      row.bootToReply = elapsed(before)
      row.assets = await page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter((e) => /\/assets\//.test(e.name) && /\.(js|css)$/.test(e.name) && e.responseEnd)
          .reduce(
            (o, e) => ({
              requests: o.requests + 1,
              encoded: o.encoded + e.encodedBodySize,
              decoded: o.decoded + e.decodedBodySize,
            }),
            { requests: 0, encoded: 0, decoded: 0 },
          ),
      )
    }
    const status = now()
    const view = JSON.parse(cli(entry, root, env, 'status'))
    row.status = elapsed(status)
    assert.equal(view.url, ready.url)
    assert.equal(view.preferred, 'workbench')
    if (index >= 0) record.raw.push(row)
  } finally {
    try {
      await context?.close()
    } finally {
      if (host && exited) {
        if (host.connected) host.disconnect()
        const timer = setTimeout(() => host.kill('SIGKILL'), 6000)
        const [code, signal] = await exited.finally(() => clearTimeout(timer))
        if (code !== 0 || signal) record.failures.push({ id, index, code, signal, logs })
      }
      rmSync(scope, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
try {
  if (browserCheck) {
    browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
    record.browser = browser.version()
  }
  for (let i = -warm; i < samples; i++) {
    const pairs = i % 2 === 0 ? builds : builds.toReversed()
    for (const [order, [id, dist]] of pairs.entries()) {
      try {
        await onceThrough(id, dist, i, order)
      } catch (error) {
        record.failures.push({ id, index: i, message: String(error) })
        if (i < 0 || record.failures.length > 3) throw error
      }
    }
  }
} finally {
  await browser?.close()
  record.loadAfter = loadavg()
  for (const [id] of builds) {
    const summary = {}
    for (const field of ['help', 'host', 'input', 'bootToInput', 'toReply', 'bootToReply', 'status']) {
      const values = record.raw
        .filter((x) => x.id === id)
        .map((r) => r[field])
        .filter(Number.isFinite)
        .toSorted((a, b) => a - b)
      if (!values.length) continue
      const p = (f) => values[Math.ceil(values.length * f) - 1]
      summary[field] = { n: values.length, p50: p(0.5), p95: p(0.95), max: p(1) }
    }
    record.summary[id] = summary
  }
  writeFileSync(join(out, 'startup.json'), JSON.stringify(record, null, 2) + '\n')
  console.log(
    { loadBefore: record.loadBefore, loadAfter: record.loadAfter },
    JSON.stringify(record.summary),
    record.failures,
  )
  if (record.failures.length || record.raw.length !== samples * builds.length) process.exitCode = 1
}
