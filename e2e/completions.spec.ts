import { resolve } from 'node:path'
import { test, button, expect, capture, fits } from './fixtures.ts'

test('keyboard commands and scoped mentions distinguish duplicate names and reuse a delivered edition', async ({
  desk: p,
  space,
}) => {
  const input = p.getByLabel('工作要求')
  await input.fill('/')
  const menu = p.getByRole('listbox')
  await expect(menu).toContainText('表格')
  await input.press('ArrowDown')
  await expect(menu.locator('[aria-selected=true]')).toContainText('笔记')
  await input.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(input).toHaveValue('/')
  await input.fill('/表')
  await input.press('Tab')
  await expect(input).toHaveValue('/表格 ')
  await expect(p.locator('.human')).toHaveCount(0)
  await button(p, '工作目录').click()
  const d = p.getByRole('dialog')
  await p.getByLabel('本机绝对路径').fill(resolve('examples'))
  await button(d, '添加').click()
  await expect(button(d, '浏览 examples')).toBeVisible()
  await button(d, '完成').click()
  await input.fill('/表格 华东 @orders')
  await expect(menu.getByRole('option').filter({ hasText: 'orders.csv' })).toHaveCount(2)
  await fits(p)
  await capture(p, 'mentions')
  await menu.getByRole('option').filter({ hasText: 'materials/orders.csv' }).click()
  await expect(input).toHaveValue('/表格 华东 ')
  await expect(p.locator('.attachments')).toContainText('materials/orders.csv')
  await input.press('Enter')
  await expect(p.locator('.answer')).toContainText('2,350.00')
  await input.fill('/阅读 @净额')
  await expect(menu.getByRole('option').first()).toContainText('工作成果 · 第 1 版')
  await input.press('Enter')
  await expect(input).toHaveValue('/阅读 ')
  await expect(p.locator('.attachments')).toContainText('华东净额汇总.xlsx')
  await expect(p.locator('.human')).toHaveCount(1)
  await input.press('Enter')
  await expect(p.locator('.human')).toHaveCount(2)
  const detail = await space.api.item((await space.api.home()).tasks[0]!.id)
  expect(detail.turns.at(-1)?.files).toEqual([detail.artifacts[0]?.editions[0]?.resource.id])
})
test('suggestions keep IME confirmation, literal code, email addresses and modified drafts intact', async ({
  desk: p,
}) => {
  await p.setViewportSize({ width: 390, height: 844 })
  const input = p.getByLabel('工作要求')
  for (const text of ['收件人 name@host', '`@原件', '```md\n/命令', '/usr/bin']) {
    await input.fill(text)
    await expect(p.getByRole('listbox')).toHaveCount(0)
  }
  await input.fill('/')
  await expect(p.getByRole('listbox')).toBeVisible()
  await capture(p, 'commands-phone')
  await input.dispatchEvent('compositionstart')
  // Emit an actual composing key event. A synthetic Playwright press would also
  // insert a native newline because no OS input method is controlling this page.
  await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true })
  await input.dispatchEvent('compositionend')
  await expect(input).toHaveValue('/')
  await expect(p.locator('.human')).toHaveCount(0)
  await p.getByRole('option').filter({ hasText: '/笔记' }).click()
  await expect(input).toHaveValue('/笔记 ')
  await expect(input).toBeFocused()
  await fits(p)
})

test('a late file selection leaves the text the user typed during capture intact', async ({
  desk: p,
}) => {
  await button(p, '工作目录').click()
  const d = p.getByRole('dialog')
  await p.getByLabel('本机绝对路径').fill(resolve('examples/materials'))
  await button(d, '添加').click()
  await expect(button(d, '浏览 materials')).toBeVisible()
  await button(d, '完成').click()
  const input = p.getByLabel('工作要求')
  await input.fill('@orders')
  const option = p.getByRole('option', { name: /orders\.csv/ })
  await expect(option).toBeVisible()
  const begun = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await p.route('**/api/capture', async (route) => {
    const response = await route.fetch()
    begun.resolve()
    await release.promise
    await route.fulfill({ response })
  })
  try {
    await option.click()
    await begun.promise
    await input.fill('换一份')
    release.resolve()
    await expect(button(p, '发送')).toBeEnabled()
    await expect(input).toHaveValue('换一份')
    await expect(p.locator('.attachments')).toContainText('materials')
    await expect(button(p, '移除 orders.csv')).toHaveCount(0)
  } finally {
    release.resolve()
  }
})

test('the first desktop keystroke reaches the composer without a click and survives the initial refresh', async ({
  desk,
  space,
}) => {
  const field = desk.getByLabel('工作要求')
  await expect(field).toBeFocused()
  await desk.keyboard.press('a')
  await desk.keyboard.insertText('按月汇总')
  await expect(field).toHaveValue('a按月汇总')
  const before = (await space.api.home()).cursor
  await space.api.addRoot(resolve('examples', 'materials'))
  await expect.poll(async () => (await space.api.home()).cursor).toBeGreaterThan(before)
  await desk.reload()
  await expect(field).toHaveValue('a按月汇总')
  await expect(field).toBeFocused()
})
