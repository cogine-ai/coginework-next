import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
import type { Page } from '@playwright/test'

function invoice(n: number) {
  return {
    name: '回款记录.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        '合同号,负责组,实收金额,状态',
        ...Array.from({ length: 5000 }, (_, i) =>
          i === 4371
            ? 'XQ-73H5,湖滨组,' + n + ',到账'
            : 'RX-' + (35000 + i) + ',制作组,' + ((i * 17) % 50000) + ',到账',
        ),
      ].join('\n'),
    ),
  }
}
async function check(p: Page, amount: string) {
  await button(p, '定位原文 回款记录.csv · A4373').click()
  await expect(p.locator('.selected-hit')).toHaveText('XQ-73H5')
  await expect(p.locator('.long-sheet thead')).toContainText('实收金额')
  await expect(p.locator('.long-sheet thead th').nth(3)).toBeInViewport()
  await expect(p.locator('tr[data-current] [data-cell="C4373"]')).toHaveText(amount)
  await expect(p.locator('tr[data-current] [data-cell="C4373"]')).toBeInViewport()
  await fits(p)
}

test('the original read stays reachable after reload and branch despite a same-name replacement', async ({
  desk: p,
  space,
}) => {
  const file = p.getByLabel('添加文件', { exact: true })
  await file.setInputFiles(invoice(78431))
  await submit(p, '/阅读 XQ-73H5')
  await expect(p.locator('.reading-links')).toContainText('A4373')
  await space.api.upload('回款记录.csv', invoice(360).buffer)
  await p.reload()
  await check(p, '78431')
  await button(p, '收起资料栏').click()
  await button(p, '从这里分叉').click()
  await expect(p.getByRole('button', { name: /独立分支.*返回/ })).toBeVisible()
  await check(p, '78431')
  await expect(p.getByLabel('查找原文')).not.toBeFocused()
})

test.describe('actual Pi tool links', () => {
  test.use({ configurable: true })
  test('only real tool results can create a source link, and target the specified file among namesakes', async ({
    page: p,
    space,
  }) => {
    const provider = await chatService((_req, i) => {
      if (i === 0) return { tool: 'read_material', args: { source: '2', query: 'XQ-73H5' } }
      if (i === 1) return { tool: 'read_material', args: { source: '2', cell: 'C4373' } }
      return {
        text: '第二份回款记录里，合同 **XQ-73H5** 的实收金额是 **78,431 元**，负责组是湖滨组。\n\n请复核 C1。',
      }
    })
    try {
      await space.api.changeModels(connection(provider.baseUrl))
      await p.goto(space.host.url)
      await p.getByLabel('添加文件', { exact: true }).setInputFiles([invoice(360), invoice(78431)])
      await expect(p.locator('.chip .file-link')).toHaveCount(2)
      await submit(p, '帮我查一下第二份表里，合同 XQ-73H5 到账多少，哪个组负责？')
      await expect(p.locator('.answer')).toContainText('请复核 C1')
      await expect(p.locator('.reading-links button')).toHaveCount(2)
      await expect(p.locator('.reading-links')).not.toContainText('C1')
      await check(p, '78431')
      await capture(p, 'verify-reading')
      await button(p, '定位原文 回款记录.csv · C4373').click()
      await expect(p.getByRole('dialog', { name: '单元格 C4373' })).toContainText('78431')
      await button(p.getByRole('dialog'), '关闭').click()
      await button(p, '定位原文 回款记录.csv · A4373').click()
      await expect(p.locator('.selected-hit')).toHaveText('XQ-73H5')
      await expect(p.locator('.reading-links')).toContainText('C4373')
    } finally {
      await provider.close()
    }
  })

  test('a single matching row is visible and can be inspected during the first model request and after reload', async ({
    page: p,
    space,
  }) => {
    const gate = Promise.withResolvers<void>()
    const provider = await chatService(() => ({
      beforeHeaders: gate.promise,
      text: '回款为 78,431 元，负责组是湖滨组。',
    }))
    try {
      await space.api.changeModels(connection(provider.baseUrl))
      await p.goto(space.host.url)
      await p.getByLabel('添加文件', { exact: true }).setInputFiles(invoice(78431))
      await submit(p, '帮我查一下合同 XQ-73H5 到账多少，哪个组负责？')
      const early = p.locator('.sample-row')
      await expect(early).toContainText('湖滨组')
      await expect(early).toContainText('78431')
      await expect(p.getByRole('status', { name: '模型进度' })).toBeVisible()
      await capture(p, 'sample-reading')
      await p.setViewportSize({ width: 390, height: 844 })
      await p.reload()
      await expect(early).toContainText('78431')
      await capture(p, 'sample-reading-mobile')
      await fits(p)
      await early.click()
      await expect(p.locator('tr[data-current] [data-cell="C4373"]')).toHaveText('78431')
      await button(p, '收起资料栏').click()
      gate.resolve()
      await expect(p.locator('.answer')).toContainText('回款为 78,431 元')
      await expect(early).toHaveCount(0)
      await expect(p.locator('.reading-links button')).toHaveCount(1)
      await check(p, '78431')
      expect(provider.calls.length).toBe(1)
    } finally {
      gate.resolve()
      await provider.close()
    }
  })
})
