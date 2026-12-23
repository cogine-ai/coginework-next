import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { test, expect, button, fits, capture } from './fixtures.ts'
import { readWorkbook } from '../src/host/files/tables.ts'
test('receive a plain method directory on a narrow screen, preview before import, try its example and export only the shared files', async ({
  page: p,
  space,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-guide-'))
  try {
    await space.api.addRoot(dir)
    await p.goto(space.host.url)
    await button(p, '方法库').click()
    await p.setViewportSize({ width: 375, height: 798 })
    const d = p.getByRole('dialog')
    await button(d, '导入方法目录').click()
    await d.locator('input[type=file]').setInputFiles(resolve('examples/dispatch'))
    await expect(d).toContainText('未接入')
    await expect(d).toContainText('可跳过')
    expect((await space.api.home()).methods).toHaveLength(0)
    await fits(p)
    await capture(p, 'import-method')
    await button(d, '加入方法库').click()
    await button(d, '试用').click()
    await button(d, '先试公开样例').click()
    await expect(p.locator('.answer').last()).toContainText('读回并核对表头和 4 行数据')
    await expect(p.locator('.result-file')).toBeVisible()
    await fits(p)
    await capture(p, 'sample-checked')
    await p.setViewportSize({ width: 1280, height: 825 })
    await button(p, '方法库').click()
    await d.getByRole('button', { name: /分拣交接/ }).click()
    await button(d, '分享已保存的做法').click()
    await expect(d.getByLabel('样例要求')).not.toHaveValue('')
    await button(d, '预览分享内容').click()
    await d.getByLabel('新目录名').fill('手册')
    await button(d, '写入新目录').click()
    await expect.poll(() => readdirSync(dir)).toEqual(['手册'])
    const files = readdirSync(join(dir, '手册')).sort()
    expect(files).toEqual(['CHECKS.md', 'METHOD.md', 'example', 'method.json'])
    const manifest = JSON.parse(readFileSync(join(dir, '手册/method.json'), 'utf8'))
    expect(manifest).not.toHaveProperty('agentId')
    expect(manifest).not.toHaveProperty('bindings')
    expect(manifest.verify.table.at(-1)).toEqual(['全部记录', '4', '21'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the README walkthrough leaves the sample intact and downloads a new workbook for the next shift', async ({
  desk: p,
  context,
  space,
}) => {
  await p.setViewportSize({ width: 1320, height: 820 })
  const d = p.getByRole('dialog')
  await button(p, '方法库').click()
  await button(d, '导入方法目录').click()
  await d.locator('input[type=file]').setInputFiles(resolve('examples/dispatch'))
  await button(d, '加入方法库').click()
  await button(d, '试用').click()
  await button(d, '先试公开样例').click()
  await expect(p.locator('.answer').last()).toContainText('读回并核对表头和 4 行数据')
  const sample = p.url()
  const workbook = async () => {
    await p.locator('.result-file').click()
    const [file] = await Promise.all([p.waitForEvent('download'), p.getByLabel('下载原件').click()])
    return readWorkbook(readFileSync(await file.path()))
  }
  const sampleRows = await workbook()
  expect(sampleRows[2]).toEqual(['溪口', '1', '0'])
  expect(sampleRows[4]).toEqual(['全部记录', '4', '21'])
  await button(p, '方法库').click()
  const row = d.locator('.directory-row').filter({ hasText: '分拣交接' })
  await button(row, '试用').click()
  await d.getByLabel('选择新材料').setInputFiles(resolve('examples/dispatch-next.csv'))
  await button(d, '在新任务中试用').click()
  await expect(p.locator('.answer').last()).toContainText('槐屋')
  expect(p.url()).not.toBe(sample)
  const current = await workbook()
  expect(current.slice(1, 4)).toEqual([
    ['槐屋', '2', '38'],
    ['新池', '1', '19'],
    ['全部记录', '3', '57'],
  ])
  await expect(p.locator('.toast')).toHaveCount(0)
  await fits(p)
  await p.mouse.move(260, 40)
  await capture(p, 'next-shift')
  const narrow = await context.newPage()
  await narrow.setViewportSize({ width: 390, height: 812 })
  await narrow.goto(sample)
  await expect(narrow.locator('.answer').last()).toContainText('松桥')
  await expect(narrow.locator('.answer').last()).not.toContainText('槐屋')
  await expect(narrow.locator('.result-file')).toBeVisible()
  await fits(narrow)
  await capture(narrow, 'first-shift')
  await narrow.close()
  expect((await space.api.home()).tasks).toHaveLength(2)
})
