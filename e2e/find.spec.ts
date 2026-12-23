import { test, expect, button, capture, fits } from './fixtures.ts'
import { formFixture } from '../test/fixtures/form.ts'
import { worksheets } from '../test/fixtures/worksheets.ts'
import type { Page } from '@playwright/test'

async function read(p: Page, name: string, mimeType: string, buffer: Buffer) {
  await p.getByLabel('添加文件', { exact: true }).setInputFiles({ name, mimeType, buffer })
  await p.locator('.chip .file-link').click()
  await button(p, '在原件中查找').click()
  return p.getByLabel('查找原文', { exact: true })
}

test('locate an off-page contract by full text or address on a phone. Read beyond the cell limit', async ({
  desk: p,
}) => {
  await p.setViewportSize({ width: 375, height: 800 })
  const rows = ['合同号,负责组,实收金额,记录']
  for (let i = 1; i <= 5000; i++)
    rows.push(
      i === 4372
        ? 'XQ-73H5,湖滨组,78431,' + '回执已归档。'.repeat(2490) + '湖滨项目签收证明，尾号 7069'
        : 'RX-' + (35000 + i) + ',策划组,' + ((i * 17) % 50000) + ',到账',
    )
  const input = await read(p, '回款记录.csv', 'text/csv', Buffer.from(rows.join('\n')))
  await input.fill('XQ-73H5')
  await expect(p.locator('.selected-hit')).toHaveAttribute('data-cell', 'A4373')
  await expect(p.locator('.sheet mark')).toBeInViewport()
  await expect(p.locator('[data-cell="C4373"]')).toHaveText('78431')
  await fits(p)
  await capture(p, 'find-contract')
  await input.fill('C4373')
  await button(p, '打开单元格 C4373').click()
  await expect(p.getByRole('dialog')).toContainText('78431')
  await button(p.getByRole('dialog'), '关闭').click()
  await input.fill('签收证明')
  await expect(p.locator('.selected-hit')).toHaveAttribute('data-cell', 'D4373')
  await expect(p.locator('.hit-context mark')).toHaveText('签收证明')
  await expect(p.locator('.selected-hit')).toBeInViewport()
  await button(p, 'D4373').click()
  await expect(p.locator('.cell-content mark')).toBeInViewport()
  await expect(p.locator('.cell-content')).toContainText('尾号 7069')
  await fits(p)
  await capture(p, 'find-cell')
  await button(p, '上一段').click()
  await expect(button(p, '下一段')).toBeEnabled()
  await button(p, '下一段').click()
  await expect(p.locator('.cell-content')).toContainText('尾号 7069')
  await button(p.getByRole('dialog'), '关闭').click()
  await button(p, '关闭查找').click()
  await button(p, '查看完整单元格 D4373').click()
  await expect(p.locator('.cell-content')).not.toContainText('尾号 7069')
  await button(p, '下一段').click()
  await expect(p.locator('.cell-content')).toContainText('尾号 7069')
})

test('switching worksheets and changing the search discard late replies', async ({ desk: p }) => {
  const input = await read(
    p,
    '多表.xlsx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    Buffer.from(worksheets()),
  )
  const picker = p.getByLabel('选择工作表')
  let release!: () => void
  const waiting = new Promise<void>((ok) => (release = ok))
  await p.route('**/api/resources/*?query=735*', async (route) => {
    const response = await route.fetch()
    await waiting
    await route.fulfill({ response }).catch(() => undefined)
  })
  const request = p.waitForRequest((r) => r.url().includes('query=735'))
  await input.fill('735')
  await request
  await input.fill('上海')
  await expect(p.locator('.sheet mark')).toHaveText('上海')
  await picker.selectOption('Orders')
  release()
  await expect(input).toHaveValue('')
  await input.fill('100')
  await expect(p.locator('.sheet mark')).toBeVisible()
  await expect(p.locator('.hit-context')).not.toContainText('735')
  await input.fill('981')
  await expect(p.locator('.find-controls')).toContainText('无匹配')
  await expect(p.locator('.selected-hit')).toHaveCount(0)
  await input.press('Escape')
  await expect(input).toHaveCount(0)
  await expect(picker).toHaveValue('Orders')
  await fits(p)
})

test('literal match navigation wraps, spans page boundaries and reaches the end of a 2MB note', async ({
  desk: p,
}) => {
  const text =
    'a'.repeat(63998) +
    '💡[费用].* 甲\n' +
    'abc\n'.repeat(510000) +
    '乙 💡[费用].* 尾号 0429\n' +
    '待核对\n'.repeat(21)
  const input = await read(p, '现场记录.txt', 'text/plain', Buffer.from(text))
  await input.fill('💡[费用].*')
  const result = p.locator('.find-controls [role=status]')
  const match = p.locator('.document-text mark')
  await expect(result).toHaveText('1 / 2')
  await expect(match).toHaveText('💡[费用].*')
  await expect(match).toBeInViewport()
  await input.press('Enter')
  await expect(result).toHaveText('2 / 2')
  await expect(p.locator('.document-text')).toContainText('尾号 0429')
  await expect(match).toBeInViewport()
  await button(p, '下一处匹配').click()
  await expect(result).toHaveText('1 / 2')
  await expect(p.locator('.document-text')).toContainText('甲')
  await input.fill('待核对')
  await expect(result).toHaveText('1 / 21')
  await input.press('Shift+Enter')
  await expect(result).toHaveText('21 / 21')
  await expect(match).toBeInViewport()
  await input.press('Enter')
  await expect(result).toHaveText('1 / 21')
  await fits(p)
})

test('a PDF search lands on the page containing the field, without enabling edits', async ({
  desk: p,
}) => {
  const input = await read(p, '展位登记.pdf', 'application/pdf', Buffer.from(formFixture()))
  await input.fill('SECOND')
  await expect(p.locator('.hit-context')).toContainText('第 2 页')
  await expect(p.getByAltText('第 2 页原件')).toBeVisible()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  await input.fill('KEEP-37')
  await expect(p.getByAltText('第 1 页原件')).toBeVisible()
  await fits(p)
  await capture(p, 'find-pdf')
})
