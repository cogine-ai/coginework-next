// Optional run against a real, already installed local tool-using model.
// The paired device is a mobile Chrome context on loopback.
import { startHost } from '../dist/host/server.js'
import { Client } from '../dist/protocol/client.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, existsSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from '@playwright/test'

export async function pairedCheck(name, check) {
  const out = resolve(process.env.CW_EVIDENCE ?? 'artifacts', name)
  const root = mkdtempSync(join(tmpdir(), 'cw-paired-'))
  const model = process.argv[2]
  const button = (p, name) => p.getByRole('button', { name, exact: true })
  const shot = (p, name) => p.screenshot({ path: join(out, name + '.png'), animations: 'disabled' })
  const report = {
    platform: process.platform,
    started: new Date().toISOString(),
    mode: 'Ollama, compiled host, loopback, independent browser contexts',
  }
  mkdirSync(out, { recursive: true })
  let host, browser, owner, phone
  try {
    host = await startHost({
      root,
      port: 0,
      modelEnv: { CW_DEFAULT_MODEL: model },
      remote: { address: 'http://127.0.0.1:0', port: 0 },
    })
    const api = new Client(host.url, host.secret)
    const home = await api.home()
    const local = home.models.find(
      (m) => m.id === home.preferred && m.local && m.id.startsWith('ollama/'),
    )
    assert.ok(
      local && (!model || local.id === model),
      '需要本机已有的 Ollama 模型，未下载模型或调用云端',
    )
    report.model = local.id
    const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH ?? (existsSync(mac) ? mac : undefined),
    })
    report.browser = browser.version()
    owner = await browser.newPage({ viewport: { width: 1380, height: 884 }, locale: 'zh-CN' })
    phone = await browser.newPage({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
      isMobile: true,
      hasTouch: true,
    })
    for (const p of [owner, phone]) p.setDefaultTimeout(12000)
    await owner.goto(host.url)
    async function connect(access, task) {
      await button(owner, '设置').click()
      const dialog = owner.getByRole('dialog')
      await dialog.getByText('连接设备').click()
      await dialog.getByLabel('新设备权限').selectOption(access)
      await button(dialog, '生成配对码').click()
      const code = await dialog.locator('code').innerText()
      await phone.goto(host.connectUrl + '/#pair=' + code + '&task=' + task)
      await phone.getByLabel('设备名称').fill('随身浏览器')
      await button(phone, '申请连接').click()
      const verification = await phone.locator('.verification').innerText()
      assert.match(verification, /^\d{6}$/)
      assert.equal(await dialog.locator('.verification').innerText(), verification)
      await button(dialog, '确认连接').click()
      await phone.locator('.human').last().waitFor()
      await button(dialog, '关闭').click()
    }
    await check({ host, api, owner, phone, local, connect, button, report, shot, out })
    const devices = (await api.connections()).devices
    assert.equal(devices.length, 1)
    await api.manage({ kind: 'revoke', deviceId: devices[0].id })
    await phone.getByText(/原连接已撤销/).waitFor()
    report.revoked = true
    report.ok = true
    console.log(report)
  } finally {
    writeFileSync(join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n')
    await browser?.close()
    await host?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
