import { chromium, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { unpackTestExtension } from './extension-fixture.mjs'
import { startHost } from '../dist/host/server.js'
import { Client } from '../dist/protocol/client.js'

const temp = mkdtempSync(join(tmpdir(), 'cw-clip-'))
const extension = join(temp, 'extension')
const proof = join(process.env.CW_EVIDENCE ?? 'artifacts', 'browser')
mkdirSync(proof, { recursive: true })
const file = readFileSync('examples/materials/orders.csv', 'utf8').trim()
const table =
  '<table>' +
  file
    .split(/\r?\n/)
    .map(
      (row) =>
        '<tr>' +
        row
          .split(',')
          .map((cell) => '<td>' + cell + '</td>')
          .join('') +
        '</tr>',
    )
    .join('') +
  '</table>'
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  const decoy = req.url.startsWith('/other')
  res.end(`<!doctype html><title>${decoy ? '其他账号' : '季度结算'}</title>
  <main><p>当月核对</p><p hidden>隐藏的文字</p>
  <input value="输入框内容"><textarea>内部备注</textarea>
  ${decoy ? '其他账号记录' : table}
  <table><tr><td colspan="2">说明</td></tr></table>
  <table><tr><td>  =1+2</td><td>-30</td><td>有,逗号</td></tr></table>
  </main>`)
})
let host, ctx, other
const errors = []
const button = (page, name) => page.getByRole('button', { name, exact: true })
try {
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
  const origin = 'http://127.0.0.1:' + server.address().port
  host = await startHost({
    root: join(temp, 'workspace'),
    port: 0,
    modelEnv: { CW_OFFLINE: '1' },
    remote: { address: 'http://127.0.0.1:0', port: 0 },
  })
  const owner = new Client(host.url, host.secret)
  const res = await fetch(host.url + '/coginework-browser.zip')
  assert.equal(res.headers.get('content-type'), 'application/zip')
  unpackTestExtension(extension, new Uint8Array(await res.arrayBuffer()))
  const options = {
    headless: true,
    ...(process.env.CW_EXTENSION_CHROME
      ? { executablePath: process.env.CW_EXTENSION_CHROME }
      : { channel: 'chromium' }),
    args: ['--use-mock-keychain', '--password-store=basic'],
  }
  // On macOS, --lang sets the renderer language while extension message
  // catalogs come from the app's AppleLanguages. Override it for this test
  // process only. The user's Chrome profile and system settings are untouched.
  const mac = process.platform === 'darwin'
  const launcher = join(temp, 'chrome-language')
  if (mac)
    writeFileSync(
      launcher,
      '#!/bin/sh\nexec "$CW_TEST_CHROME" -AppleLanguages "($CW_TEST_LANGUAGE)" "$@"\n',
      { mode: 0o700 },
    )
  const launch = (locale) =>
    chromium.launchPersistentContext(join(temp, 'chrome-' + locale), {
      ...options,
      ...(mac && {
        executablePath: launcher,
        ignoreDefaultArgs: ['about:blank'],
        env: {
          ...process.env,
          CW_TEST_CHROME: options.executablePath ?? chromium.executablePath(),
          CW_TEST_LANGUAGE: locale,
        },
      }),
      locale,
      args: [
        ...options.args,
        '--lang=' + locale,
        '--disable-extensions-except=' + extension,
        '--load-extension=' + extension,
      ],
    })
  const english = await launch('en-US')
  try {
    english.setDefaultTimeout(8000)
    const worker = english.serviceWorkers()[0] ?? (await english.waitForEvent('serviceworker'))
    const tab = english.pages()[0]
    await tab.goto(origin + '/orders')
    const popup = await english.newPage()
    await tab.bringToFront()
    await popup.goto('chrome-extension://' + new URL(worker.url()).host + '/popup.html')
    await expect(popup.locator('html')).toHaveAttribute('lang', 'en')
    await expect(popup.locator('#submit')).toHaveText('Preview in workspace →')
    await expect(popup.locator('#choice option').first()).toHaveText('Table 1 · 7 rows × 5 columns')
    await expect(popup.locator('#status')).toContainText('merged cells')
    await expect(popup.locator('pre')).toHaveText(file)
    await expect(popup.locator('h1')).toHaveText('季度结算')
    await popup
      .locator('body')
      .screenshot({ animations: 'disabled', path: join(proof, 'popup-en.png') })
  } finally {
    await english.close()
  }
  ctx = await launch('zh-CN')
  ctx.setDefaultTimeout(8000)
  ctx.on('page', (page) => page.on('pageerror', (e) => errors.push(e.message)))
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
  const bridge = new URL(worker.url()).host
  const previous = ctx.pages()[0]
  await previous.goto(host.url)
  await previous.getByLabel('工作要求').fill('/表格 华东')
  const decoy = await ctx.newPage()
  await decoy.goto(origin + '/other')
  const fixture = await ctx.newPage()
  const source = origin + '/orders?demo=private#value'
  await fixture.goto(source)
  async function popup() {
    const page = await ctx.newPage()
    await fixture.bringToFront()
    await page.goto('chrome-extension://' + bridge + '/popup.html')
    await expect(page.locator('h1')).toHaveText('季度结算')
    await expect(page.locator('small')).toHaveText(origin + '/orders')
    await expect(page.locator('#submit')).toBeEnabled()
    await page.locator('#port').fill(new URL(host.url).port)
    return page
  }
  const stale = await popup()
  const changed = '原页面已变化'
  await expect(stale.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(stale.locator('#submit')).toHaveText('在工作台预览 →')
  await expect(stale.locator('#choice option').first()).toHaveText('表格 1 · 7 行 × 5 列')
  await expect(stale.locator('#status')).toContainText('合并单元格')
  await expect(stale.locator('pre')).toHaveText(file)
  await stale.locator('select').selectOption({ index: 1 })
  await expect(stale.locator('pre')).toHaveText(`'=1+2,-30,"有,逗号"`)
  await stale.locator('select').selectOption({ index: 2 })
  await expect(stale.locator('pre')).not.toContainText(/输入框内容|内部备注|隐藏的文字|其他账号/)
  await stale.locator('select').selectOption({ index: 0 })
  await fixture
    .locator('td')
    .first()
    .evaluate((el) => (el.textContent = 'changed'))
  await stale.locator('#submit').evaluate((el) => el.click())
  await expect(stale.locator('#status')).toContainText(changed)
  await stale.close()
  await fixture.reload()
  await fixture
    .locator('p')
    .first()
    .evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      getSelection().addRange(range)
    })
  const selected = await popup()
  await expect(selected.locator('pre')).toHaveText('当月核对')
  await fixture.reload()
  await selected.locator('#submit').evaluate((el) => el.click())
  await expect(selected.locator('#status')).toContainText(changed)
  await selected.close()
  const changedTab = await popup()
  await decoy.bringToFront()
  await changedTab.locator('#submit').evaluate((el) => el.click())
  await expect(changedTab.locator('#status')).toContainText(changed)
  await changedTab.close()
  const page = await popup()
  await page.locator('body').screenshot({ animations: 'disabled', path: join(proof, 'popup.png') })
  const newTab = ctx.waitForEvent('page')
  // Keep the source as the active tab while invoking the popup's genuine submit handler.
  await page.locator('#submit').evaluate((el) => el.click())
  const desk = await newTab
  let handoff
  desk.on('framenavigated', (frame) => {
    if (frame.url().includes('#clip=')) handoff = frame.url()
  })
  await expect(desk.getByRole('dialog', { name: '网页摘录' })).toBeVisible()
  await expect(desk.locator('.clip-preview')).toHaveText(file)
  assert.equal(desk.url(), new URL(host.url).origin + '/')
  assert.equal((await owner.home()).tasks.length, 0)
  await desk.screenshot({ animations: 'disabled', path: join(proof, 'clip.png') })
  await button(desk, '加入草稿').click()
  await expect(desk.locator('.chip .file-link')).toHaveText('季度结算.csv')
  await expect(desk.getByLabel('工作要求')).toHaveValue('/表格 华东')
  assert.equal((await owner.home()).tasks.length, 0)
  assert.ok(handoff && !/private|orders|A101/.test(handoff))
  const second = await desk.evaluate(
    (href) =>
      chrome.runtime.sendMessage(new URL(href).hash.split('bridge=')[1], {
        kind: 'take',
        nonce: new URLSearchParams(new URL(href).hash.slice(1)).get('clip'),
      }),
    handoff,
  )
  assert.equal(second, null)
  await previous.goto('about:blank')
  await previous.goto(handoff)
  await expect(previous.getByRole('alert')).toContainText('过期')
  await button(desk, '发送').click()
  await expect(desk.locator('.answer')).toContainText('2,350.00')
  const task = (await owner.home()).tasks[0].id
  // Pair a completely separate browser profile, then open the same result on mobile.
  const invite = await owner.manage({ kind: 'invite', access: 'control' })
  other = await chromium.launch({ ...options })
  const phone = await other.newPage({
    locale: 'zh-CN',
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  phone.setDefaultTimeout(9000)
  await phone.goto(invite.url)
  await button(phone, '申请连接').click()
  await expect(phone.locator('.verification')).toBeVisible()
  const [pending] = (await owner.connections()).devices
  assert.equal(await phone.locator('.verification').innerText(), pending.check)
  await owner.manage({ kind: 'approve', access: 'control', deviceId: pending.id })
  await expect(phone.getByLabel('工作要求')).toBeVisible()
  await phone.goto(host.connectUrl + '/#task=' + task)
  await expect(phone.locator('.answer')).toContainText('2,350.00')
  await phone.locator('.result-file').click()
  await expect(phone.locator('.sheet')).toContainText('2350')
  await phone.screenshot({ animations: 'disabled', path: join(proof, 'phone.png') })
  assert.deepEqual(errors, [])
  console.log(
    'Page capture passed. Tab binding, reload and content changes, selection, CSV, one-use handoff, existing draft and paired mobile workbook verified.',
  )
} finally {
  await other?.close()
  await ctx?.close()
  await host?.close()
  server.close()
  rmSync(temp, { recursive: true, force: true })
}
