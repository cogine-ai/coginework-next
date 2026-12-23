import { test, button, expect, capture, fits, submit } from './fixtures.ts'
import { printJob } from '../test/fixtures/print-job.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
import { join } from 'node:path'

test.use({ configurable: true })
test('a paired phone can decide exactly the selected action while the host watches', async ({
  page: desk,
  space,
  browser,
}) => {
  const sheet = printJob(join(space.root, 'press.json'), 'ready', 'RU-106')
  await space.api.manageExtensions({
    kind: 'connector',
    revision: (await space.api.extensions()).revision,
    config: sheet.config,
  })
  const info = await space.api.manageExtensions({ kind: 'list', id: 'pressroom' })
  const provider = await chatService((_, i) => {
    if (i > 2) return { text: '印务室已经确认放行。' }
    const tool = i === 1 ? 'release' : 'sheet'
    const version = info.tools!.find((t) => t.name === tool)!.version
    return {
      tool: 'mcp_call',
      args: {
        server: 'pressroom',
        tool,
        version,
        parameters: JSON.stringify({ id: sheet.id, ...(i === 1 ? { edition: 4 } : {}) }),
      },
    }
  })
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await desk.goto(space.host.url)
    await submit(desk, '查印务室 RU-106，合格就提交一次。')
    await expect(button(desk, '允许一次')).toBeEnabled()
    const phone = await context.newPage()
    const invitation = await space.api.manage({ kind: 'invite', access: 'control' })
    if (!('url' in invitation)) throw Error()
    await phone.goto(invitation.url + '&' + desk.url().split('#')[1])
    await phone.getByLabel('设备名称').fill('外勤手机')
    await button(phone, '申请连接').click()
    await expect(phone.locator('.verification')).toBeVisible()
    const pair = (await space.api.connections()).devices[0]!
    await space.api.manage({ kind: 'approve', deviceId: pair.id, access: 'control' })
    await expect(phone.locator('.question')).toContainText('请在主机确认')
    await expect(button(phone, '允许一次')).toHaveCount(0)
    await button(desk, '设置').click()
    await desk.getByRole('button', { name: /^连接设备/ }).click()
    const manage = async () => {
      await button(desk, '确认权限').click()
      const panel = desk.getByRole('dialog', { name: '可确认的操作' })
      await expect(panel.getByRole('checkbox')).toHaveCount(1)
      await panel.getByRole('checkbox', { name: /pressroom \/ release/ }).click()
      return panel
    }
    const panel = await manage()
    await capture(desk, 'operation-permissions')
    await button(panel, '保存权限').click()
    await expect(button(phone, '允许一次')).toBeEnabled()
    await button(await manage(), '保存权限').click()
    await expect(button(phone, '允许一次')).toHaveCount(0)
    expect(sheet.events().map((e) => e.name)).toEqual(['sheet'])
    await button(await manage(), '保存权限').click()
    await expect(button(phone, '允许一次')).toBeEnabled()
    await desk.keyboard.press('Escape')
    await expect(button(desk, '允许一次')).toBeEnabled()
    await expect(phone.locator('.question')).toContainText('本机已获授权')
    await phone.reload()
    await expect(button(phone, '允许一次')).toBeEnabled()
    await fits(phone)
    await capture(phone, 'phone-decision')
    await button(phone, '允许一次').click()
    await expect(desk.locator('.question.answered')).toContainText('由外勤手机处理')
    await expect(button(desk, '允许一次')).toHaveCount(0)
    await expect(button(phone, '允许一次')).toHaveCount(0)
    await expect(phone.getByText('印务室已经确认放行。', { exact: true })).toBeVisible()
    expect(sheet.events().map((e) => e.name)).toEqual(['sheet', 'release', 'sheet'])
  } finally {
    await context.close()
    await provider.close()
  }
})

test('when the host stops a question, the unsent phone answer can be appended after reload without resubmission', async ({
  page: desk,
  space,
  browser,
}) => {
  const provider = await chatService(() => ({
    tool: 'ask_user',
    args: { question: '需要多少把折叠椅？' },
  }))
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await desk.goto(space.host.url)
    await submit(desk, '帮我确认会场座席。')
    await expect(desk.getByLabel('回答问题')).toBeVisible()
    const phone = await context.newPage()
    const invitation = await space.api.manage({ kind: 'invite', access: 'control' })
    if (!('url' in invitation)) throw Error()
    await phone.goto(invitation.url + '&' + desk.url().split('#')[1])
    await button(phone, '申请连接').click()
    await expect(phone.locator('.verification')).toBeVisible()
    const d = (await space.api.connections()).devices[0]!
    await space.api.manage({ kind: 'approve', deviceId: d.id, access: 'control' })
    await phone.getByLabel('工作要求').fill('还想确认花台布置')
    await phone.getByLabel('回答问题').fill('需要折叠椅 127 把，靠墙摆放')
    await button(desk, '停止当前运行').click()
    await expect(phone.getByText('已停止当前运行')).toBeVisible()
    await phone.reload()
    await expect(phone.getByLabel('工作要求')).toHaveValue('还想确认花台布置')
    await expect(button(phone, '追加到草稿')).toBeVisible()
    await fits(phone)
    await capture(phone, 'recovered-answer')
    await button(phone, '追加到草稿').click()
    await expect(phone.getByLabel('工作要求')).toHaveValue(
      '还想确认花台布置\n需要折叠椅 127 把，靠墙摆放',
    )
    await phone.reload()
    await expect(phone.getByLabel('工作要求')).toHaveValue(/花台布置\n需要折叠椅/)
    await expect(button(phone, '追加到草稿')).toHaveCount(0)
    await expect(desk.getByText(/需要折叠椅 127/)).toHaveCount(0)
    expect(provider.calls.length).toBe(1)
  } finally {
    await context.close()
    await provider.close()
  }
})
