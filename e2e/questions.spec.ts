import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('a paired phone can finish several questions after refresh while a late desktop response loses the race', async ({
  page: desk,
  space,
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  const pending = Promise.withResolvers<void>(),
    started = Promise.withResolvers<void>()
  const provider = await chatService((req, i) => {
    if (!i)
      return {
        tool: 'ask_user',
        args: {
          question: '有两处需要确认',
          fields: [
            { prompt: '汇总周期', choices: ['按月', '按周'] },
            { prompt: '需要单列哪些项目？', multiple: true, choices: ['退款', '折扣', '补贴'] },
          ],
        },
      }
    const s = JSON.stringify(req.messages)
    return {
      text:
        s.includes('按月') && s.includes('退款、折扣、取消订单') && !s.includes('按季度')
          ? '汇总范围已确定。'
          : '收到错误内容',
    }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await desk.goto(space.host.url)
    await submit(desk, '帮我整理新一期简报')
    await expect(button(desk, '提交回答')).toBeDisabled()
    const phone = await context.newPage()
    const invite = await space.api.manage({ kind: 'invite', access: 'control' })
    if (!('url' in invite)) throw Error()
    await phone.goto(invite.url + '&' + desk.url().split('#')[1])
    await button(phone, '申请连接').click()
    await expect(phone.locator('.verification')).toBeVisible()
    const request = (await space.api.connections()).devices[0]!
    await space.api.manage({ kind: 'approve', deviceId: request.id, access: 'control' })
    await button(phone, '按周').click()
    await button(phone, '按月').click()
    await expect(button(phone, '按周')).toHaveAttribute('aria-pressed', 'false')
    await expect(button(phone, '提交回答')).toBeDisabled()
    await button(phone, '退款').click()
    await button(phone, '折扣').click()
    await phone.getByLabel('填写需要单列').fill('取消订单')
    await phone.reload()
    await expect(button(phone, '按月')).toHaveAttribute('aria-pressed', 'true')
    await expect(phone.getByLabel('填写需要单列')).toHaveValue('取消订单')
    await expect(button(phone, '提交回答')).toBeEnabled()
    await fits(phone)
    await capture(phone, 'questions-phone')
    await expect(button(desk, '提交回答')).toBeDisabled()
    await button(desk, '按月').click()
    await desk.getByLabel('填写汇总周期').fill('按季度')
    await expect(button(desk, '按月')).toHaveAttribute('aria-pressed', 'false')
    await button(desk, '补贴').click()
    await capture(desk, 'questions')
    await desk.route('**/api/command', async (route) => {
      started.resolve()
      await pending.promise
      await route.continue()
    })
    await button(desk, '提交回答').click()
    await started.promise
    await button(phone, '提交回答').click()
    await expect(phone.getByText('汇总范围已确定。', { exact: true })).toBeVisible()
    const late = desk.waitForResponse((r) => r.url().endsWith('/api/command'))
    pending.resolve()
    expect((await late).ok()).toBe(false)
    await expect(desk.locator('.question.answered')).toContainText('退款、折扣、取消订单')
    await expect(desk.getByLabel('未发送的回答')).toHaveCount(0)
    expect(
      await desk.evaluate(() =>
        Object.keys(sessionStorage).filter((k) => k.includes('.reply.') || k.includes('.returned.')),
      ),
    ).toEqual([])
    await expect(phone.getByRole('button', { name: '提交回答' })).toHaveCount(0)
    expect(
      await phone.evaluate(() => Object.keys(sessionStorage).some((k) => k.includes('.reply.'))),
    ).toBe(false)
    const chooser = phone.waitForEvent('filechooser')
    await button(phone, '拍照添加').click()
    const camera = await chooser
    expect(await camera.element().getAttribute('capture')).toBe('environment')
    await camera.setFiles('web/public/icon-180.png')
    await expect(phone.locator('.chip')).toContainText('icon-180.png')
    await fits(phone)
    expect(provider.calls).toHaveLength(2)
  } finally {
    pending.resolve()
    await provider.close()
    await context.close()
  }
})
