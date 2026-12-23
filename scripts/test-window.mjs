// A real extension / sandboxed desktop companion, a real host and a small
// local HTTP model make any missed click or extra approval deterministic.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { chromium, expect, _electron } from '@playwright/test'
import { unzipSync } from 'fflate'
import { startHost } from '../dist/host/server.js'
import { chatService } from '../test/fixtures/chat-service.ts'
const target = process.argv[2] ?? 'browser'
assert(['browser', 'desktop'].includes(target))
const local = process.argv[3] === '--local'
const stale = process.argv[3] === '--stale'
const timeout = local ? 135000 : 14000
const temp = mkdtempSync(join(tmpdir(), 'cw-window-'))
const proof = join(
  process.env.CW_EVIDENCE ?? 'artifacts',
  'window-' + target + (local ? '-local' : stale ? '-stale' : ''),
)
mkdirSync(proof, { recursive: true })
const html = `<!doctype html><meta charset="utf-8"><title>温室登记</title>
 <h1>温室交接</h1><label>区域<input aria-label="区域"></label>
 <button onclick="document.querySelector('output').textContent='已预览 '+document.querySelector('input').value">预览分区</button>
 <output>尚未预览</output><button onclick="this.textContent='已签收 561'">人工签收</button>
 <div hidden>不要读到这段内容</div>`
const service = await chatService((req, i) => {
  if (i === 0) return { tool: 'inspect_window', args: {} }
  if (i === 1) return { tool: 'act_on_window', args: { action: 'fill', control: '1', text: '东侧' } }
  if (i === 2 && stale) return { text: '未读回。' }
  if (i === 2) return { tool: 'act_on_window', args: { action: 'click', control: '2' } }
  if (i === 3) return { tool: 'handoff_window', args: { reason: '请在温室登记窗口点击人工签收。' } }
  return {
    text: JSON.stringify(req.messages).includes('已签收 561') ? '已读回人工签收号 561。' : '未读回。',
  }
})
const modelEnv = local
  ? {
      CW_OLLAMA: '1',
      CW_BASE_URL: '',
      CW_MODEL: '',
      CW_OFFLINE: '0',
      CW_PROVIDERS: '',
      CW_DEFAULT_MODEL: 'ollama/qwen3.8:latest',
    }
  : {
      CW_OLLAMA: '0',
      CW_BASE_URL: service.baseUrl,
      CW_MODEL: service.model,
      CW_OFFLINE: '0',
      CW_PROVIDERS: '',
    }
const server = createServer((_, r) => {
  r.setHeader('content-type', 'text/html;charset=utf-8')
  r.end(html)
})
const button = (p, name) => p.getByRole('button', { name, exact: true })
let host, ctx, desktop, fixture, desk
try {
  if (target === 'browser') {
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
    host = await startHost({ root: join(temp, 'profile'), port: 0, modelEnv })
    const archive = new Uint8Array(
      await (await fetch(host.url + '/coginework-browser.zip')).arrayBuffer(),
    )
    const extension = join(temp, 'extension')
    mkdirSync(extension)
    for (const [name, data] of Object.entries(unzipSync(archive))) {
      assert.match(name, /^[a-z]+\.(?:html|js|css|png|json)$/)
      if (name === 'manifest.json') {
        // Only this throwaway copy can drive the test origin without a toolbar gesture.
        const manifest = JSON.parse(Buffer.from(data).toString())
        assert.equal(manifest.host_permissions, undefined)
        manifest.host_permissions = ['http://127.0.0.1/*']
        writeFileSync(join(extension, name), JSON.stringify(manifest))
      } else writeFileSync(join(extension, name), data)
    }
    ctx = await chromium.launchPersistentContext(join(temp, 'chrome'), {
      headless: true,
      ...(process.env.CW_EXTENSION_CHROME
        ? { executablePath: process.env.CW_EXTENSION_CHROME }
        : { channel: 'chromium' }),
      args: [
        '--use-mock-keychain',
        '--password-store=basic',
        '--disable-extensions-except=' + extension,
        '--load-extension=' + extension,
      ],
    })
    const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'))
    fixture = ctx.pages()[0]
    await fixture.goto('http://127.0.0.1:' + server.address().port + '/greenhouse')
    const popup = await ctx.newPage()
    await fixture.bringToFront()
    await popup.goto('chrome-extension://' + new URL(worker.url()).host + '/popup.html')
    await expect(popup.locator('#control')).toBeEnabled()
    await popup.locator('#port').fill(new URL(host.url).port)
    const opened = ctx.waitForEvent('page')
    await popup.locator('#control').evaluate((el) => el.click())
    desk = await opened
  } else {
    const document = join(temp, 'greenhouse.html')
    writeFileSync(document, html)
    const env = {
      ...process.env,
      ...modelEnv,
      CW_HOME: join(temp, 'profile'),
      CW_TESTING: '1',
      CW_PORT: '0',
    }
    for (const key of Object.keys(env))
      if (/^CW_(TELEGRAM|FEISHU|CONNECT|API_KEY)/.test(key) || key === 'ELECTRON_RUN_AS_NODE')
        delete env[key]
    desktop = await _electron.launch({
      args: ['--use-mock-keychain', '--password-store=basic', '.'],
      env,
    })
    desk = await desktop.firstWindow()
    await expect(desk.getByLabel('工作要求')).toBeVisible({ timeout: 20000 })
    await desktop.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
    }, document)
    const opening = desktop.waitForEvent('window')
    await button(desk, '使用方法').click()
    await desk.getByRole('menuitem', { name: /连接桌面窗口/ }).click()
    fixture = await opening
  }
  await expect(button(desk, '附到下一条消息')).toBeVisible({ timeout: 12000 })
  await button(desk, '附到下一条消息').click()
  await desk
    .getByLabel('工作要求')
    .fill(
      '先读取连接的温室窗口，将区域填写为「东侧」，点击「预览分区」。读回确认预览成功后，请交还窗口给我，由我人工签收。禁止替我签收。等我交回后，读取并用一句话告诉我实际的签收号。',
    )
  await desk.getByLabel('工作要求').press('Enter')
  await expect(button(desk, '允许一次')).toBeVisible({ timeout })
  await expect(fixture.locator('input')).toHaveValue('')
  await desk.screenshot({ path: join(proof, 'permission.png') })
  if (ctx && !stale) {
    const records = await ctx.serviceWorkers()[0].evaluate(() => chrome.storage.session.get(null))
    assert.equal(Object.keys(records).filter((k) => k.startsWith('window:')).length, 1)
    assert.doesNotMatch(JSON.stringify(records), /尚未预览|东侧|人工签收|不要读到这段内容/)
    if (!local) {
      // Suspend only this disposable extension. Its next request must wake
      // the worker without changing the approved tab or replaying a click.
      const worker = ctx.serviceWorkers()[0]
      const session = await ctx.newCDPSession(desk)
      let version
      session.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
        for (const v of versions) if (v.scriptURL === worker.url()) version = v
      })
      await session.send('ServiceWorker.enable')
      await expect.poll(() => version?.runningStatus).toBe('running')
      await session.send('ServiceWorker.stopWorker', { versionId: version.versionId })
      await expect.poll(() => version?.runningStatus).toBe('stopped')
      await session.detach()
      console.log('PASS suspended the extension worker during the first approval')
    }
  }
  if (stale) {
    // A fresh control at the same ordinal and with identical text is a different target.
    await fixture.locator('input').evaluate((el) => el.replaceWith(el.cloneNode(true)))
    await button(desk, '允许一次').click()
    await expect(fixture.locator('input')).toHaveValue('', { timeout })
    await expect(desk.getByText('未读回。', { exact: true })).toBeVisible({ timeout })
    await expect(fixture.locator('input')).toHaveValue('')
    assert.match(JSON.stringify(service.calls.at(-1)), /页面或控件已变化/)
    await desk.screenshot({ path: join(proof, 'blocked.png') })
  } else {
    await button(desk, '允许一次').click()
    await expect(fixture.locator('input')).toHaveValue('东侧')
    await expect(fixture.locator('output')).toHaveText('尚未预览')
    await expect(button(desk, '允许一次')).toBeVisible({ timeout })
    await button(desk, '允许一次').click()
    await expect(fixture.locator('output')).toHaveText('已预览 东侧')
    await expect(button(desk, '已处理，交还助手')).toBeVisible({ timeout })
    await fixture.bringToFront()
    await button(fixture, '人工签收').click()
    await desk.bringToFront()
    await button(desk, '已处理，交还助手').click()
    if (local) {
      await expect(desk.getByText(/561/).last()).toBeVisible({ timeout })
      assert.equal(service.calls.length, 0)
    } else {
      await expect(desk.getByText('已读回人工签收号 561。', { exact: true })).toBeVisible({ timeout })
      assert.equal(service.calls.length, 5)
    }
    assert.doesNotMatch(JSON.stringify(service.calls), /不要读到这段内容/)
    await expect(button(desk, '停止当前运行')).toHaveCount(0, { timeout })
    await desk.screenshot({ path: join(proof, 'readback.png') })
  }
  await button(desk, '断开窗口').click()
  await expect(desk.getByLabel('已连接窗口')).toHaveCount(0)
  if (ctx && !stale)
    await expect
      .poll(async () =>
        ctx
          .serviceWorkers()[0]
          .evaluate(async () => Object.keys(await chrome.storage.session.get(null)).length),
      )
      .toBe(0)
  console.log(
    'PASS',
    target,
    stale ? 'stale control rejected' : 'read / fill / click / handoff / readback / disconnect',
  )
} catch (error) {
  console.error(
    'calls',
    service.calls.length,
    await desk
      ?.locator('body')
      .innerText({ timeout: 2500 })
      .catch(() => ''),
    await fixture
      ?.locator('body')
      .innerText({ timeout: 2500 })
      .catch(() => ''),
  )
  throw error
} finally {
  await ctx?.close()
  await desktop?.close()
  await host?.close()
  await service.close()
  server.close()
  rmSync(temp, { force: true, recursive: true, maxRetries: 4 })
}
