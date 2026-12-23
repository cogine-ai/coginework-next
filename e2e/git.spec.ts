import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, button, capture, fits } from './fixtures.ts'
import { repository } from '../test/fixtures/repository.ts'

test('compare staged and unstaged paths, reject a changed patch, attach an immutable copy without granting the folder', async ({
  desk: p,
  space,
}) => {
  const temp = mkdtempSync(join(tmpdir(), 'cw-review-'))
  try {
    const { name, write, folder } = repository(temp)
    const field = p.getByLabel('工作要求')
    await field.fill('/阅读')
    await button(p, '工作目录').click()
    await p.getByLabel('本机绝对路径').fill(folder)
    const dialog = p.getByRole('dialog')
    await button(dialog, '添加').click()
    await button(dialog, '查看 Git 改动 月 报').click()
    await expect(dialog).toContainText('work')
    await expect(dialog).not.toContainText('private')
    await button(dialog, '已暂存 ' + name).click()
    const diff = dialog.getByLabel('差异正文')
    await expect(diff).toContainText('报价 42')
    await expect(diff).toContainText('+暂存 57')
    await expect(diff).not.toContainText('当前 63')
    await button(dialog, '返回列表').click()
    await button(dialog, '未暂存 ' + name).click()
    await expect(diff).toContainText('+当前 63')
    await expect(diff).not.toContainText('目录以外')
    await capture(p, 'git')
    await fits(p)
    write('当前 62')
    await button(dialog, '加入草稿').click()
    await expect(dialog.getByRole('alert')).toContainText('已变化')
    await button(dialog, '刷新改动').click()
    await expect(diff).toContainText('+当前 62')
    await button(dialog, '加入草稿').click()
    await expect(dialog).toHaveCount(0)
    await expect(field).toHaveValue('/阅读')
    await expect(p.locator('.file-link')).toContainText('.diff')
    write('另一份未提交内容')
    await p.locator('.file-link').click()
    await expect(p.getByLabel('差异正文')).toContainText('+当前 62')
    await button(p, '收起资料栏').click()
    await button(p, '发送').click()
    await expect(p.locator('.answer')).toContainText('当前 62')
    await expect(p.locator('.answer')).not.toContainText('另一份未提交内容')
    expect((await space.api.home()).tasks[0]?.roots).toEqual([])
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
