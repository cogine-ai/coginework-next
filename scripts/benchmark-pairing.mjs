import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { startHost } from '../dist/host/server.js'
import { Client } from '../dist/protocol/client.js'

const total = process.argv.includes('--smoke') ? 3 : 100
const warm = total === 3 ? 1 : 10
const out = resolve(process.env.CW_EVIDENCE ?? 'artifacts', 'performance')
mkdirSync(out, { recursive: true })
const root = mkdtempSync(join(tmpdir(), 'cw-pair-bench-'))
const report = {
  timestamp: new Date().toISOString(),
  platform: process.platform,
  arch: process.arch,
  node: process.version,
  cpu: cpus()[0]?.model,
  cores: cpus().length,
  loadBefore: loadavg(),
  measurement:
    'DOM click to first observed visible element in the other browser context, milliseconds, localhost',
  total,
  warm,
  samples: [],
  failures: [],
}
try {
  report.head = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
} catch {}
const button = (page, name) => page.getByRole('button', { name, exact: true })
// Two isolated browser contexts on one physical clock. No cross-machine
// timestamp subtraction, no Playwright actionability wait inside the sample.
async function start(page, name) {
  const target = button(page, name)
  await target.evaluate((el) => {
    el.addEventListener(
      'click',
      () => {
        window.lastClick = performance.timeOrigin + performance.now()
      },
      { once: true, capture: true },
    )
  })
  await target.click()
  return page.evaluate(() => window.lastClick)
}
function visible(page, selector) {
  return page.evaluate(
    (selector) =>
      new Promise((yes, no) => {
        const deadline = performance.now() + 6000
        function probe() {
          const el = document.querySelector(selector)
          if (
            el?.getClientRects().length &&
            !el.disabled &&
            getComputedStyle(el).visibility === 'visible'
          )
            yes(performance.timeOrigin + performance.now())
          else if (performance.now() > deadline) no(Error('Missing interactive element'))
          else requestAnimationFrame(probe)
        }
        requestAnimationFrame(probe)
      }),
    selector,
  )
}
function summary(key) {
  const values = report.samples.map((s) => s[key]).sort((a, b) => a - b)
  const percentile = (p) => values[Math.ceil(values.length * p) - 1]
  return { n: values.length, p50: percentile(0.5), p95: percentile(0.95), max: values.at(-1) }
}
let browser, host
try {
  host = await startHost({
    root,
    port: 0,
    modelEnv: { CW_OFFLINE: '1' },
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  })
  const api = new Client(host.url, host.secret)
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? (existsSync(mac) ? mac : undefined),
  })
  report.browser = browser.version()
  const owner = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1360, height: 866 } })
  const phone = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  for (const p of [owner, phone]) p.setDefaultTimeout(8000)
  await owner.goto(host.url)
  await button(owner, '连接设备').click()
  for (let n = -warm; n < total; n++) {
    try {
      const invite = await api.manage({ kind: 'invite', access: 'control' })
      await phone.goto(invite.url)
      const [verified, claim] = await Promise.all([
        visible(owner, '.verify-device .verification'),
        start(phone, '申请连接'),
      ])
      const verifyMs = verified - claim
      assert.equal(
        await owner.locator('.verification').innerText(),
        await phone.locator('.verification').innerText(),
      )
      const [ready, approval] = await Promise.all([
        visible(phone, 'textarea[aria-label="工作要求"]'),
        start(owner, '确认连接'),
      ])
      const usableMs = ready - approval
      assert.ok(verifyMs > 0 && usableMs > 0)
      const [device, ...extra] = (await api.connections()).devices
      assert.equal(extra.length, 0)
      assert.equal(device.state, 'active')
      if (n >= 0)
        report.samples.push({ verifyMs: +verifyMs.toFixed(2), usableMs: +usableMs.toFixed(2) })
      await phone.goto('about:blank')
      await api.manage({ kind: 'revoke', deviceId: device.id })
      await owner.locator('.verify-device').waitFor({ state: 'detached' })
    } catch (error) {
      report.failures.push({ trial: n, message: error.name })
      throw error
    }
  }
} finally {
  report.summary = { verifyMs: summary('verifyMs'), usableMs: summary('usableMs') }
  report.loadAfter = loadavg()
  writeFileSync(
    join(out, total === 3 ? 'pair-smoke.json' : 'pairing.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  console.log(report.summary, report.failures)
  await browser?.close()
  await host?.close()
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
