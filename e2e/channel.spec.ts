import { test, expect, button, capture, fits } from './fixtures.ts'
import { fakeFeishu, quote } from '../test/fixtures/feishu.ts'
import { fakeTelegram } from '../test/fixtures/channel.ts'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { startHost } from '../src/host/server.ts'
test('review an unknown channel reply without rerunning the original task, then unlink', async ({
  page: p,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'cw-tg-'))
  const tg = await fakeTelegram((n) => (n === 1 ? 'lost' : 'sent'))
  const main: typeof import('../src/host/server.ts') = await import(
    new URL('../dist/host/server.js', import.meta.url).href
  )
  let host: Awaited<ReturnType<typeof startHost>> | undefined
  try {
    host = await main.startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' }, telegram: tg.config })
    await p.goto(host.url)
    await tg.receive(host.url, 101, '/提醒 提交电子报')
    await p.getByRole('button', { name: /渠道投递.*待核对/ }).click()
    const d = p.getByRole('dialog', { name: '渠道投递' })
    await expect(d).toContainText('原消息 101')
    await expect(d).toContainText('回执不明')
    await button(d, '核对结果').click()
    await expect(d).toContainText('重复发送可能产生两份消息')
    await capture(p, 'channel')
    await button(d, '确认未收到，补发').click()
    await expect(d).toContainText('没有需要核对')
    await button(d, '全部').click()
    await expect(d).toContainText('回执 102')
    await expect(d).toContainText('尝试 2 次')
    expect(tg.sent[0]).toEqual(tg.sent[1])
    await p.setViewportSize({ width: 390, height: 840 })
    await fits(p)
    await button(d, '解除关联').click()
    await button(d, '确认解除').click()
    await expect(d).toContainText('已解除')
    await button(d, '查看任务').click()
    await expect(p.locator('.human')).toHaveCount(1)
    await expect(p.locator('.answer')).toContainText('提交电子报')
  } finally {
    await p.close()
    await host?.close()
    tg.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('the compiled host lists both transports and the correct delivery target on a phone', async ({
  page: p,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'cw-feishu-'))
  const fs = await fakeFeishu()
  const tg = await fakeTelegram()
  const main: typeof import('../src/host/server.ts') = await import(
    new URL('../dist/host/server.js', import.meta.url).href
  )
  let host: Awaited<ReturnType<typeof startHost>> | undefined
  try {
    host = await main.startHost({
      root,
      port: 0,
      modelEnv: { CW_OFFLINE: '1' },
      feishu: { ...fs.config, files: true, inputs: true },
      telegram: tg.config,
    })
    await p.goto(host.url)
    await button(p, '渠道投递').click()
    const panel = p.getByRole('dialog', { name: '渠道投递' })
    await expect(panel).toContainText('长连接已建立')
    await expect(panel).toContainText('回调入口就绪')
    await expect(panel).toContainText('可引用私聊资料')
    fs.refs.set('om_orders', {
      name: '华东回款明细.csv',
      bytes: readFileSync('examples/materials/orders.csv'),
    })
    const ask = quote('om_record_058', 'om_orders', '/表格 华东')
    await fs.receive(ask)
    await expect(panel).toContainText('回执 om_sent2')
    await expect(panel).toContainText('华东净额汇总.xlsx')
    await expect(panel).toContainText('原消息 om_record_058')
    await capture(p, 'feishu')
    await p.setViewportSize({ width: 375, height: 812 })
    await fits(p)
    await capture(p, 'feishu-mobile')
    expect(fs.downloads).toEqual(['om_orders'])
    await button(panel, '查看任务').first().click()
    await expect(p.locator('.answer')).toContainText('2,350.00')
    await expect(p.locator('.answer table')).toContainText('1,500.00')
    await expect(p.locator('.thread')).toContainText('华东回款明细.csv')
    await fits(p)
    await capture(p, 'feishu-work-mobile')
    expect(fs.sent.length).toBe(2)
    expect(tg.sent.length).toBe(0)
  } finally {
    await host?.close()
    await fs.close()
    tg.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
})
