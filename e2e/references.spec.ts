import { test, button, expect, fits, capture } from './fixtures.ts'
import { issue } from '../test/fixtures/public-item.ts'

test('external items keep a stable selected snapshot and late updates leave historical messages intact', async ({
  desk: p,
  space,
}) => {
  const modal = p.getByRole('dialog', { name: '外部事项' })
  const open = async () => {
    await button(p, '使用方法').click()
    await p.getByRole('menuitem', { name: /外部事项/ }).click()
    await expect(modal).toBeVisible()
  }
  // Verify the starting draft separately from the attachment edit.
  const input = p.getByLabel('工作要求')
  await input.click()
  await expect(input).toBeFocused()
  await input.fill('/阅读')
  await expect(input).toHaveValue('/阅读')
  await open()
  const url = modal.getByLabel('GitHub Issue 或 PR 链接')
  await url.fill('https://github.com.example.net/example/inbox/issues/71')
  await button(modal, '核对来源').click()
  await expect(modal.getByRole('alert')).toContainText('完整链接')
  await url.fill(issue + '#issuecomment-10')
  await button(modal, '核对来源').click()
  await expect(modal.locator('pre')).toContainText('华东 2350')
  await expect(modal).toContainText('已读 1 条讨论')
  await expect(modal.getByRole('link', { name: /example\/inbox/ })).toHaveAttribute('href', issue)
  await button(modal, '加入草稿').click()
  await expect(input).toHaveValue('/阅读')
  await button(p, '发送').click()
  await expect(p.locator('.answer').first()).toContainText('华东 2350')
  const task = (await space.api.home()).tasks[0]!.id
  await button(p, '打开资料栏').click()
  await button(p, '外部事项').click()
  await p.route(
    '**/api/command',
    async (route) => {
      const response = await route.fetch()
      expect(response.ok()).toBeTruthy()
      await route.abort()
    },
    { times: 1 },
  )
  await button(modal, '重新核对').click()
  await expect(modal.locator('pre')).toContainText('华北 3250')
  await button(modal, '与上次核对比较').click()
  await expect(modal.locator('.diff .removed').last()).toContainText('华东 2350')
  await expect(modal.locator('.diff .added').last()).toContainText('华北 3250')
  await capture(p, 'reference-new')
  await p.setViewportSize({ width: 375, height: 805 })
  await modal.getByRole('combobox').selectOption({ index: 1 })
  await expect(modal.locator('pre')).toContainText('华东 2350')
  await fits(p)
  await expect(modal).toContainText('当时开放')
  await capture(p, 'reference-old')
  await button(modal, '加入草稿').click()
  await p.getByLabel('工作要求').fill('/阅读')
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toHaveCount(2)
  await expect(p.locator('.answer').last()).toContainText('华东 2350')
  await expect(p.locator('.answer').last()).not.toContainText('3250')
  const [entry] = await space.api.references(task)
  expect(entry?.revision).toBe(2)
  expect(entry?.history).toHaveLength(1)
  const item = await space.api.item(task)
  expect(item.turns[1]!.files[0]).toBe(entry?.history[0]?.id)
  await open()
  await button(modal, '解除关联').click()
  await expect(modal).toContainText('已解除关联')
  await button(modal, '关闭').click()
  await p.reload()
  await open()
  await expect(button(modal, '重新关联')).toBeVisible()
  expect((await space.api.references(task))[0]?.active).toBe(false)
})
