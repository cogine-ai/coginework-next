// Warm, sequential, single-reader loopback. Run while the machine is idle.
// Do not use it to claim a speedup over a different product or workload.
import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir, cpus, loadavg, totalmem } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'
import { Client } from '../dist/protocol/client.js'
const out = resolve(process.env.CW_EVIDENCE ?? 'artifacts', 'performance')
mkdirSync(out, { recursive: true })
const timestamp = new Date().toISOString()
const output = join(out, 'latency.json')
const total = 100,
  warm = 10
const info = cpus()
const cases = [
  { id: 'short', title: '小任务', size: 25 },
  { id: 'plain', title: '历史文本', size: 2500 },
  { id: 'rich', title: '历史表格', size: 2500 },
]
const samples = {},
  failures = [],
  runs = []
const report = {
  timestamp,
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  cpu: info[0]?.model,
  cores: info.length,
  ram: totalmem(),
  loadBefore: loadavg(),
  cases,
  total,
  warm,
  runs,
  failures,
  samples,
}
try {
  report.head = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
} catch {}
function seed(db) {
  const start = Date.now()
  db.write(() => {
    for (const { id, title, size } of cases) {
      db.task({
        id,
        title,
        agentId: 'default',
        model: 'workbench',
        origin: 'direct',
        status: 'done',
        created: start - size,
        updated: start,
        pinned: false,
        archived: false,
        paused: false,
        roots: [],
      })
      for (let i = 1; i <= size; i++) {
        const t = start - size + i
        const text = `${id} 对账记录 ${i} ${id === 'plain' && i === 112 ? '雾凇片区独立结算' : ''}`
        const reply =
          `${id}-${i} 已处理 6 份单据。\n\n` +
          (id === 'rich'
            ? '|订单|收入|支出|\n|---|---:|---:|\n' +
              Array.from({ length: 10 }, (_, n) => `|A${i}–${n}|500.00|100.00|`).join('\n') +
              '\n\n**本次汇总已复核。**\n\n```js\nconst net = amount - fee\n```'
            : '核对了所有订单的分类、价格与实际收款记录。请再次确认两个异地的退款项目，明细保留在原始文件。'.repeat(
                4,
              ))
        db.turn({
          id: id + '-' + i,
          taskId: id,
          text,
          reply,
          status: 'done',
          model: 'workbench',
          created: t,
          finished: t,
          attempt: 1,
          files: [],
          steps: [],
          requests: [],
          revision: 0,
        })
      }
    }
  })
}
function add(name, ms) {
  ;(samples[name] ??= []).push(ms)
}
const engines = []
let browser
try {
  const roots = process.env.CW_BASELINE_DIST
    ? [
        ['reference', resolve(process.env.CW_BASELINE_DIST)],
        ['current', resolve('dist')],
      ]
    : [['current', resolve('dist')]]
  for (const [label, dir] of roots) {
    const { Store } = await import(pathToFileURL(join(dir, 'host/store.js')))
    const { startHost } = await import(pathToFileURL(join(dir, 'host/server.js')))
    const root = mkdtempSync(join(tmpdir(), 'cw-latency-'))
    const run = { label }
    runs.push(run)
    const e = { root, label }
    engines.push(e)
    const begin = performance.now()
    const db = new Store(root)
    try {
      seed(db)
    } finally {
      db.close()
    }
    run.seedMs = performance.now() - begin
    run.bytes = statSync(join(root, 'work.sqlite')).size
    e.host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
    e.client = new Client(e.host.url, e.host.secret)
    await e.client.home()
  }
  const order = (n) => (n % 2 === 0 ? engines : engines.toReversed())
  for (let n = -warm; n < total; n++) {
    for (const e of order(n)) {
      for (const { id, size } of cases) {
        const start = performance.now()
        const item = await e.client.item(id)
        const elapsed = performance.now() - start
        assert.equal(item.turns.length, 25)
        assert.equal(item.turns.at(-1).id, id + '-' + size)
        assert.equal(!!item.before, size > 25)
        if (n >= 0) add(e.label + '.api.' + id, elapsed)
      }
      for (const keyword of ['雾凇片区', '雾凇']) {
        const start = performance.now()
        const result = await e.client.list(keyword)
        const elapsed = performance.now() - start
        assert.deepEqual(
          result.tasks.map((t) => t.id),
          ['plain'],
        )
        if (n >= 0) add(e.label + '.search.' + keyword, elapsed)
      }
    }
  }
  if (!process.argv.includes('--api-only')) {
    const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH ?? (existsSync(mac) ? mac : undefined),
    })
    report.browser = browser.version()
    for (const e of engines) {
      const p = (e.page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        locale: 'zh-CN',
      }))
      p.on('pageerror', (error) => failures.push(error.message))
      await p.goto(e.host.url)
      await p.getByLabel('工作要求').waitFor()
      await p.evaluate(() => document.fonts.ready.then(() => true))
    }
    for (let n = -warm; n < total; n++) {
      for (const e of order(n)) {
        const p = e.page
        const name = e.label === 'current' ? 'ui.' : e.label + '.ui.'
        if (engines.length > 1) {
          await p.bringToFront()
          await p.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())))
        }
        for (const sample of cases) {
          const elapsed = await p.evaluate(
            ({ id, title, size }) =>
              new Promise((resolve, reject) => {
                const button = Array.from(document.querySelectorAll('.nav-task')).find(
                  (b) => b.title === title,
                )
                if (!button) return reject(new Error('Task missing: ' + title))
                const start = performance.now()
                let feedback
                button.click()
                const check = () => {
                  const now = performance.now()
                  if (now - start > 4000) return reject(new Error('Not visible: ' + id))
                  if (feedback === undefined && button.getAttribute('aria-current') === 'page')
                    feedback = now - start
                  const answers = document.querySelectorAll('.answer')
                  const el = answers[answers.length - 1]
                  if (
                    answers.length === 25 &&
                    el?.textContent.includes(id + '-' + size + ' ') &&
                    (id !== 'rich' ||
                      (el.querySelectorAll('table tbody tr').length === 10 &&
                        el.querySelector('pre code')?.textContent.includes('amount - fee'))) &&
                    el.getBoundingClientRect().top < innerHeight &&
                    el.getBoundingClientRect().bottom > 0
                  ) {
                    requestAnimationFrame(() => resolve([feedback, performance.now() - start]))
                  } else requestAnimationFrame(check)
                }
                requestAnimationFrame(check)
              }),
            sample,
          )
          assert.ok(elapsed.every((v) => typeof v === 'number' && Number.isFinite(v)))
          if (n >= 0) {
            add(name + 'select', elapsed[0])
            add(name + sample.id, elapsed[1])
          }
        }
      }
    }
    for (const e of engines)
      await e.page.screenshot({
        path: join(out, e.label === 'current' ? 'history.png' : 'reference-history.png'),
        animations: 'disabled',
      })
  }
} catch (error) {
  failures.push(String(error))
  process.exitCode = 1
} finally {
  await browser?.close()
  for (const e of engines) {
    await e.host?.close()
    rmSync(e.root, { recursive: true, force: true })
  }
  const summary = {}
  for (const [label, raw] of Object.entries(samples)) {
    const values = raw.toSorted((a, b) => a - b)
    const percentile = (f) => Math.round(values[Math.ceil(f * values.length) - 1] * 1000) / 1000
    summary[label] = { n: raw.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) }
  }
  Object.assign(report, { summary, loadAfter: loadavg() })
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ runs, summary, failures, output }, null, 2))
  if (failures.length) process.exitCode = 1
}
