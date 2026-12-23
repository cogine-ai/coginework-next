import { test, expect, button, fits, capture } from './fixtures.ts'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
test('preview true and false examples, detect a race, then deliver only newly eligible records', async ({
  desk: p,
  space,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'orchard-'))
  const path = join(dir, '采摘.csv')
  const rows = '筐号,品种,成色\nP1,黄桃,可装车\nP2,黄金梨,待复检\n'
  try {
    writeFileSync(path, rows)
    await button(p, '工作计划').click()
    await button(p, '新建计划').click()
    const d = p.getByRole('dialog', { name: '新建计划' })
    await d.getByLabel('计划名称').fill('采摘装车')
    await d.getByLabel('每次执行的工作').fill('/提醒 转到月台')
    await button(d, '指定每次读取的文件').click()
    await p.getByLabel('本机绝对路径').fill(dir)
    await button(p, '添加').click()
    await p.getByRole('dialog', { name: '从目录添加文件' }).getByText('采摘.csv').click()
    await button(d, '只在特定记录变化时执行').click()
    await button(d, '添加条件').click()
    await d.getByLabel('判断列 1').selectOption('成色')
    await d.getByLabel('条件值 1').fill('可装车')
    await expect(d).toContainText('不符合 · P2')
    await expect(d).toContainText('符合 · P1')
    await p.setViewportSize({ width: 390, height: 844 })
    await d.getByText(/不符合 · P2/).scrollIntoViewIfNeeded()
    await fits(p)
    await capture(p, 'observe')
    writeFileSync(path, rows.replace('黄桃', '水蜜桃'))
    await button(d, '保存计划').click()
    await expect(d).toContainText('预览后观测文件变了')
    await button(d, '重新核对样本').click()
    await expect(d).toContainText('不符合 · P2')
    await button(d, '保存计划').click()
    const list = p.getByRole('dialog', { name: '工作计划' })
    await expect(list).toContainText('按「筐号」区分')
    writeFileSync(path, rows.replace('待复检', '可装车'))
    await button(list, '立即检查新命中').click()
    await expect(list).toContainText('上次命中 1 条 · P2')
    await button(list, '查看上次结果').click()
    await expect(p.locator('.answer').last()).toContainText('转到月台')
    await expect(p.locator('.answer').last()).toContainText('P2（新满足）')
    expect((await space.api.home()).schedules[0]?.last?.hit?.keys).toEqual(['P2'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
