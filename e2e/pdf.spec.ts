import { join } from 'node:path'
import { test, expect, button, capture, fits, submit } from './fixtures.ts'
import { formFixture } from '../test/fixtures/form.ts'
import type { Page } from '@playwright/test'

async function attach(p: Page) {
  await p
    .getByLabel('添加文件', { exact: true })
    .setInputFiles({ name: '展位登记.pdf', mimeType: 'application/pdf', buffer: formFixture() })
  await p.locator('.chip .file-link').click()
  await expect(p.getByRole('img', { name: '第 1 页原件' })).toBeVisible()
  await button(p, '显示文字').click()
  await expect(p.locator('.pdf-copy')).toContainText('Exhibitor registration')
  await button(p, '收起资料栏').click()
  await submit(p, '/笔记 艺术展\n展位预订记录')
  await p.locator('.sent-files .file-link').filter({ hasText: '展位登记.pdf' }).click()
  await expect(button(p, '填写表单')).toBeVisible()
}

test('fill and reopen a two-page PDF, preserving original, old editions and unsaved fields across page switches', async ({
  desk: p,
}) => {
  await attach(p)
  await button(p, '填写 Exhibitor reference').click()
  const dialog = p.getByRole('dialog', { name: '填写 PDF 表单' })
  const text = dialog.getByRole('textbox', { name: 'Exhibitor reference' })
  await expect(text).toBeFocused()
  await text.fill('南湖艺术家 李明')
  await dialog.getByRole('combobox', { name: 'region' }).selectOption({ label: 'East' })
  await dialog.getByRole('combobox', { name: 'workshop' }).selectOption({ label: 'Printmaking' })
  await dialog.getByRole('checkbox', { name: 'Power outlet' }).check()
  await expect(dialog.getByRole('status')).toHaveText('已改 4 项')
  await expect(dialog).toContainText('KEEP-37 · 只读')
  await fits(p)
  await capture(p, 'pdf-editor')
  await button(dialog, '下一页').click()
  await expect(dialog.getByRole('textbox', { name: 'reference' })).toHaveValue('SECOND')
  await button(dialog, '上一页').click()
  await expect(text).toHaveValue('南湖艺术家 李明')
  await button(dialog, '另存副本').click()
  await expect(dialog).toHaveCount(0)
  const version = p.getByLabel('选择成果版本')
  await expect(version).toHaveValue('1')
  const copy = p.getByRole('region', { name: 'PDF 预览' })
  await expect(copy).toContainText('南湖艺术家 李明')
  await expect(copy).toContainText('Printmaking')
  await expect(copy).toContainText('East')
  await fits(p)
  await capture(p, 'pdf-saved')
  const [download] = await Promise.all([
    p.waitForEvent('download'),
    p.getByRole('link', { name: '下载原件', exact: true }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/已填写\.pdf$/)
  if (process.env.CW_EVIDENCE)
    await download.saveAs(join(process.env.CW_EVIDENCE, 'web', 'registration.pdf'))
  await button(p, '填写表单').click()
  await text.fill('A-302')
  await button(dialog, '保存新版').click()
  await expect(version).toHaveValue('2')
  await expect(copy).toContainText('A-302')
  await version.selectOption('1')
  await expect(copy).toContainText('南湖艺术家 李明')
  await button(p, '来自 展位登记.pdf').click()
  await expect(copy).toContainText('ORIGINAL')
  await expect(copy).toContainText('South')
})

test('phone form controls fit, protect an unsaved change and can save it from a narrow screen', async ({
  desk: p,
}) => {
  await p.setViewportSize({ width: 375, height: 812 })
  await attach(p)
  await fits(p)
  await capture(p, 'pdf-phone')
  await button(p, '填写表单').click()
  const dialog = p.getByRole('dialog', { name: '填写 PDF 表单' })
  await dialog.getByRole('textbox', { name: 'Exhibitor reference' }).fill('C-801')
  await button(dialog, '关闭').click()
  await button(dialog, '继续填写').click()
  await fits(p)
  await capture(p, 'pdf-phone-edit')
  await p.setViewportSize({ width: 320, height: 680 })
  await fits(p)
  await button(dialog, '另存副本').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('1')
  await expect(p.locator('.pdf-sheet')).toContainText('C-801')
  await fits(p)
})
