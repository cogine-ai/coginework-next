import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { unzipSync, strFromU8 } from 'fflate'

test('a blank workspace delivers a real workbook with a traceable cell annotation', async ({
  desk: p,
}) => {
  await capture(p, 'home')
  await p.getByText('分析表格').click()
  await expect(p.getByLabel('工作要求')).toHaveValue('/表格 华东')
  await p.locator('.file-link').first().click()
  await expect(p.locator('.sheet')).toContainText('A101')
  await button(p, '收起资料栏').click()
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('2,350.00')
  await p.locator('.result-file').first().click()
  const panel = p.getByLabel('资料和成果', { exact: true })
  await expect(panel.locator('.sheet')).toContainText('2350')
  await fits(p)
  await capture(p, 'workbook')
  await panel.getByText('2350', { exact: true }).click()
  await button(p, '添加批注').click()
  await expect(p.getByLabel('批注位置')).toHaveValue(/第 9 行.*2350/)
  await p.getByLabel('批注内容').fill('已复核退款')
  await button(p, '保存批注').click()
  await expect(panel).toContainText('已复核退款')
  const [file] = await Promise.all([p.waitForEvent('download'), p.getByLabel('下载原件').click()])
  expect(file.suggestedFilename()).toBe('华东净额汇总.xlsx')
  const xml = strFromU8(unzipSync(readFileSync(await file.path()))['xl/worksheets/sheet1.xml']!)
  expect(xml).toMatch(/SUM\(F5:F8\).*2350/)
  await p.reload()
  await expect(p.locator('.answer')).toContainText('2,350.00')
  await p.locator('.result-file').first().click()
  await expect(panel).toContainText('已复核退款')
})

test('a pinned edition stays editable across a conflicting save and history is comparable', async ({
  desk: p,
  space,
  context,
}) => {
  await submit(p, '/笔记 交接\n原始内容')
  await p.locator('.result-file').click()
  const second = await context.newPage()
  await second.goto(p.url())
  await second.locator('.result-file').click()
  for (const page of [p, second]) await button(page, '编辑').click()
  await p.getByLabel('编辑正文').fill('# 交接\n桌面未保存的修改')
  await second.getByLabel('编辑正文').fill('# 交接\n第二个窗口的修改')
  await button(second, '保存').click()
  await expect(second.getByLabel('选择成果版本')).toHaveValue('2')
  await expect(p.getByLabel('选择成果版本').locator('option')).toHaveCount(2)
  await expect(button(p, '保存')).toHaveCount(0)
  await button(p, '对照新版').click()
  await expect(p.locator('.diff .removed')).toContainText('第二个窗口的修改')
  await expect(p.locator('.diff .added')).toContainText('桌面未保存')
  await button(p, '返回草稿').click()
  await expect(p.getByLabel('编辑正文')).toHaveValue(/桌面未保存/)
  await button(second, '与上版比较').click()
  await expect(second.locator('.diff .added')).toContainText('第二个窗口的修改')
  await second.getByLabel('选择成果版本').selectOption('1')
  await expect(second.locator('.doc-scroll')).toContainText('原始内容')
  const item = await space.api.item((await space.api.home()).tasks[0]!.id)
  expect(item.artifacts[0]?.version).toBe(2)
  await second.close()
})

test('poster layers can be revised, saved and exported as SVG', async ({ desk: p }) => {
  await p.getByText('设计海报').click()
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  await button(p, '夏夜音乐会').click()
  await p.getByLabel('图层文字').fill('湖畔音乐会')
  await button(p, '保存').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  await expect(p.getByLabel('海报画布')).toContainText('湖畔音乐会')
  await capture(p, 'poster')
  const [file] = await Promise.all([p.waitForEvent('download'), button(p, '导出 SVG').click()])
  expect(readFileSync(await file.path(), 'utf8')).toContain('湖畔音乐会')
  const [project] = await Promise.all([
    p.waitForEvent('download'),
    p.getByLabel('下载原件', { exact: true }).click(),
  ])
  await button(p, '新建任务').click()
  await p.getByLabel('添加文件', { exact: true }).setInputFiles({
    name: project.suggestedFilename(),
    mimeType: 'application/json',
    buffer: readFileSync(await project.path()),
  })
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  await expect(p.getByLabel('海报画布')).toContainText('湖畔音乐会')
  await button(p, '湖畔音乐会').click()
  await p.getByLabel('图层文字').fill('秋日音乐会')
  await button(p, '保存').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  await fits(p)
})

test('same file name in two folders, reload and IME composition preserve the chosen material', async ({
  desk: p,
}) => {
  await button(p, '工作目录').click()
  const dialog = p.getByRole('dialog')
  for (const name of ['delivery', 'materials']) {
    await p.getByLabel('本机绝对路径').fill(resolve('examples', name))
    await button(dialog, '添加').click()
    await expect(button(p, '浏览 ' + name)).toBeVisible()
  }
  await button(p, '浏览 materials').click()
  await dialog.getByText('orders.csv').click()
  const field = p.getByLabel('工作要求')
  await field.fill('/表格 华东')
  await field.dispatchEvent('compositionstart')
  await field.press('Enter')
  await field.dispatchEvent('compositionend')
  await expect(p.locator('.human')).toHaveCount(0)
  await field.fill('/表格 华东')
  await p.reload()
  await expect(p.locator('.file-link')).toContainText('materials / orders.csv')
  await expect(field).toHaveValue('/表格 华东')
  await field.press('Enter')
  await expect(p.locator('.answer')).toContainText('2,350.00')
})

test('a picture can be inspected, transcribed and submitted without a provider', async ({
  desk: p,
}) => {
  const { receipt } = await import('../test/fixtures/receipt.ts')
  await p
    .getByLabel('添加文件', { exact: true })
    .setInputFiles({ name: 'order.png', mimeType: 'image/png', buffer: receipt() })
  await p.locator('.chip .file-link').click()
  await button(p, '提取文字').click()
  await expect(p.locator('.extracted')).toContainText('3718')
  await capture(p, 'ocr')
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('3718')
  await expect(p.locator('.answer')).toContainText('本机识别文字')
  await fits(p)
})

test('separate the save destination from working roots and check an independently edited copy', async ({
  desk: p,
  space,
}) => {
  const folder = mkdtempSync(join(tmpdir(), 'cw-out-'))
  try {
    await submit(p, '/笔记 复盘\n这是需要交付的正文。')
    await p.locator('.result-file').click()
    await button(p, '保存到工作目录').click()
    const d = p.getByRole('dialog')
    await d.getByLabel('本机绝对路径').fill(folder)
    await button(d, '添加').click()
    await expect(d.getByLabel('目标目录')).not.toHaveValue('')
    await d.getByLabel('文件名', { exact: true }).fill('daily.md')
    await button(d, '保存副本').click()
    await expect(d).toContainText('已保存并核对')
    const path = join(folder, 'daily.md')
    expect(readFileSync(path, 'utf8')).toContain('需要交付的正文')
    expect((await space.api.home()).tasks[0]?.roots).toEqual([])
    writeFileSync(path, '由外部工具补写了细节')
    await button(d, '重新核对').click()
    await expect(d).toContainText('磁盘文件已变化')
    await fits(p)
    await button(d, '另存一份').click()
    await button(d, '保存副本').click()
    await expect(d).toContainText('请另存为其他名称')
    expect(readFileSync(path, 'utf8')).toEqual('由外部工具补写了细节')
    await button(d, '完成').click()
    await button(p, '工作目录').click()
    await d.getByRole('button', { name: /^cw-out-/, pressed: false }).click()
    await button(d, '完成').click()
    await expect(button(p, '工作目录')).toContainText('1')
    await button(p, '工作目录').click()
    await d.getByRole('button', { name: /^cw-out-/, pressed: true }).click()
    await button(d, '完成').click()
    await expect(button(p, '工作目录')).not.toContainText('1')
    expect((await space.api.home()).tasks[0]?.roots).toEqual([])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
test('a local source change requires a decision and a deleted original can still be sent at its pinned version', async ({
  desk: p,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'orders-'))
  const file = join(root, 'orders.csv')
  const contents = readFileSync(resolve('examples/materials/orders.csv'), 'utf8')
  try {
    writeFileSync(file, contents)
    await button(p, '工作目录').click()
    const d = p.getByRole('dialog')
    await p.getByLabel('本机绝对路径').fill(root)
    await button(d, '添加').click()
    await d.getByRole('button', { name: /浏览 orders-/ }).click()
    await d.getByText('orders.csv').click()
    await expect(d).toHaveCount(0)
    const field = p.getByLabel('工作要求')
    await field.fill('/表格 华东')
    writeFileSync(file, contents.replace('850,0', '850,50'))
    await field.press('Enter')
    await expect(d).toContainText('源文件已修改')
    await expect(d.locator('.added')).toContainText('850 · 50')
    await expect(p.locator('.human')).toHaveCount(0)
    await capture(p, 'review')
    await button(d, '使用新版').click()
    await expect(field).toHaveValue('/表格 华东')
    await field.press('Enter')
    await expect(p.locator('.answer')).toContainText('2,300.00')
    await button(p, '新建任务').click()
    await button(p, '工作目录').click()
    await d.getByRole('button', { name: /浏览 orders-/ }).click()
    await d.getByText('orders.csv').click()
    await expect(d).toHaveCount(0)
    await field.fill('/表格 华东')
    rmSync(file)
    await field.press('Enter')
    await expect(d).toContainText('无法核对源文件')
    await button(d, '保留原版').click()
    await expect(p.locator('.attachments')).toContainText('已固定')
    await field.press('Enter')
    await expect(p.locator('.answer')).toContainText('2,300.00')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a late capture cannot close the next folder picker or attach to its draft', async ({
  desk: p,
  space,
}) => {
  await space.api.addRoot(resolve('examples', 'materials'))
  await space.api.addRoot(resolve('examples', 'delivery'))
  await button(p, '工作目录').click()
  const dialog = p.getByRole('dialog')
  await button(p, '浏览 materials').click()
  const ready = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>(),
    finished = Promise.withResolvers<void>()
  await p.route(
    '**/api/capture',
    async (route) => {
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      ready.resolve()
      await release.promise
      try {
        await route.fulfill({ response })
      } finally {
        finished.resolve()
      }
    },
    { times: 1 },
  )
  try {
    await dialog.getByText('orders.csv').click()
    await ready.promise
    await button(dialog, '关闭').click()
    await p.getByLabel('工作要求').fill('改用交付目录')
    await button(p, '工作目录').click()
    await button(p, '浏览 delivery').click()
    await expect(dialog.getByText('orders.csv')).toBeVisible()
    release.resolve()
    await finished.promise
    await p.evaluate(
      () =>
        new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
    await expect(dialog).toHaveAccessibleName('从目录添加文件')
    await dialog.getByText('orders.csv').click()
    await expect(p.locator('.chip .file-link')).toHaveCount(1)
    await expect(p.locator('.chip .file-link')).toContainText('delivery / orders.csv')
    await expect(p.getByLabel('工作要求')).toHaveValue('改用交付目录')
  } finally {
    release.resolve()
  }
})
test('a slow root registration cannot select an older save destination after the user chooses another', async ({
  desk: p,
  space,
}) => {
  const out = mkdtempSync(join(tmpdir(), 'cw-dest-'))
  const ready = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>(),
    finished = Promise.withResolvers<void>()
  try {
    const destination = await space.api.addRoot(out)
    await submit(p, '/笔记 明细\n保留新选择')
    await p.locator('.result-file').click()
    await button(p, '保存到工作目录').click()
    const dialog = p.getByRole('dialog')
    await p.route(
      '**/api/roots',
      async (route) => {
        const response = await route.fetch()
        expect(response.ok()).toBe(true)
        ready.resolve()
        await release.promise
        try {
          await route.fulfill({ response })
        } finally {
          finished.resolve()
        }
      },
      { times: 1 },
    )
    await dialog.getByLabel('本机绝对路径').fill(resolve('examples', 'delivery'))
    await button(dialog, '添加').click()
    await ready.promise
    await dialog.getByLabel('目标目录').selectOption(destination.id)
    await dialog.getByLabel('文件名', { exact: true }).fill('current.md')
    release.resolve()
    await finished.promise
    await p.evaluate(
      () =>
        new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
    await expect(dialog.getByLabel('目标目录')).toHaveValue(destination.id)
    await button(dialog, '保存副本').click()
    await expect(dialog).toContainText('已保存并核对')
    expect(readFileSync(join(out, 'current.md'), 'utf8')).toContain('保留新选择')
  } finally {
    release.resolve()
    rmSync(out, { recursive: true, force: true })
  }
})
