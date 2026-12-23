import { test, expect, button, fits } from './fixtures.ts'
import type { Command } from '../src/protocol/envelope.ts'

test('restore withdraws the unaccepted original before creating a new request and preserves its attachment', async ({
  desk,
  space,
}) => {
  let delayed!: Command
  await desk.route(
    '**/api/command',
    async (route) => {
      delayed = route.request().postDataJSON()
      await route.abort()
    },
    { times: 1 },
  )
  await desk.getByText('分析表格').click()
  await button(desk, '发送').click()
  await button(desk, '恢复草稿').click()
  await expect(desk.locator('.chip .file-link')).toContainText('订单明细.csv')
  await expect(desk.getByLabel('工作要求')).toHaveValue('/表格 华东')
  await expect(space.api.dispatch(delayed)).rejects.toThrow(/草稿/)
  await expect(desk.locator('.outgoing')).toHaveCount(0)
  expect((await space.api.home()).tasks).toHaveLength(0)
  await button(desk, '发送').click()
  await expect(desk.locator('.answer')).toContainText('2,350.00')
  expect((await space.api.home()).tasks).toHaveLength(1)
})

test('lost receipt, tab destruction and mobile reconnect keep the new draft and the submitted workbook separate', async ({
  browser,
  space,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    const phone = await context.newPage()
    const invite = await space.api.manage({ kind: 'invite', access: 'control' })
    if (!('url' in invite)) throw Error()
    await phone.goto(invite.url)
    await button(phone, '申请连接').click()
    await expect(phone.locator('.verification')).toBeVisible()
    const request = (await space.api.connections()).devices[0]!
    await space.api.manage({ kind: 'approve', deviceId: request.id, access: 'control' })
    await expect(phone.getByLabel('工作要求')).toBeVisible()
    let writes = 0
    await context.route('**/api/command', async (route) => {
      writes++
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      await route.abort('failed')
    })
    await phone.route('**/api/command/receipt', (route) => route.abort('failed'))
    await phone.locator('input[type=file]').setInputFiles('examples/materials/orders.csv')
    await expect(phone.locator('.chip .file-link')).toContainText('orders.csv')
    await phone.getByLabel('工作要求').fill('/表格 华东')
    await button(phone, '发送').click()
    await expect(button(phone, '重试原消息')).toBeVisible()
    await fits(phone)
    await context.setOffline(true)
    await phone.getByLabel('工作要求').fill('另一项未发的想法')
    await phone.close()
    await context.setOffline(false)
    const reload = await context.newPage()
    let lookups = 0
    reload.on('request', (req) => {
      if (req.url().endsWith('/api/command/receipt')) lookups++
    })
    await reload.goto(space.host.connectUrl!)
    await expect(reload.getByLabel('工作要求')).toHaveValue('另一项未发的想法')
    await expect.poll(() => lookups).toBeGreaterThan(0)
    await expect(reload.locator('.outgoing,.chip')).toHaveCount(0)
    const tasks = (await space.api.home()).tasks
    expect(tasks).toHaveLength(1)
    await reload.goto(space.host.connectUrl + '/#task=' + tasks[0]!.id)
    await expect(reload.locator('.answer')).toContainText('2,350.00')
    await expect(reload.locator('.human')).toHaveCount(1)
    expect(writes).toBe(1)
  } finally {
    await context.close()
  }
})

test('a missing reply and unavailable lookup still support explicit same-key retry', async ({
  desk,
  space,
}) => {
  let first!: Command
  await desk.route('**/api/command/receipt', (route) => route.abort('failed'), { times: 1 })
  await desk.route(
    '**/api/command',
    async (route) => {
      first = route.request().postDataJSON()
      await route.fetch()
      await route.abort('failed')
    },
    { times: 1 },
  )
  await desk.getByLabel('工作要求').fill('/提醒 办完回家')
  await button(desk, '发送').click()
  const retry = button(desk, '重试原消息')
  await expect(retry).toBeVisible()
  const replacement = desk.waitForRequest('**/api/command')
  await retry.click()
  expect((await replacement).postDataJSON()).toEqual(first)
  await expect(desk.locator('.human')).toHaveCount(1)
  expect((await space.api.home()).tasks).toHaveLength(1)
})
