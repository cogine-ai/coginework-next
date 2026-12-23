import { test, expect, submit, button, fits, capture } from './fixtures.ts'
import type { Page } from '@playwright/test'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { officeParts, readWorkbook } from '../src/host/files/tables.ts'

const example =
  '/笔记 华东订单复核\n## 本月结论\n本月 **净收入 2,350 元**。客户已确认两笔退款。\n\n| 地区 | 实收 | 退款 |\n| --- | ---: | ---: |\n| 上海 | 1,500 | 200 |\n| 杭州 | 850 | 50 |\n\n## 下月安排\n- 4 月 3 日前核对渠道余额。\n- 将核对记录追加到原单，并保留回执。\n\n> 统计口径沿用上月，已剔除已取消的订单。'
async function download(p: Page, ext: string) {
  const [download] = await Promise.all([
    p.waitForEvent('download'),
    p.getByRole('link', { name: '下载原件', exact: true }).click(),
  ])
  const bytes = readFileSync(await download.path())
  if (process.env.CW_EVIDENCE)
    await download.saveAs(join(process.env.CW_EVIDENCE, 'web', 'edited.' + ext))
  return bytes
}

async function layout(p: Page, copy = false) {
  await button(p, '排版编辑').click()
  await expect(button(p, copy ? '另存副本' : '保存新版')).toBeEnabled({ timeout: 18000 })
  return p.frameLocator('.office-body iframe')
}

test('Word editing starts on demand, recovers a dropped reply and preserves original source and edition', async ({
  desk: p,
  context,
}) => {
  const assets: string[] = []
  context.on('request', (req) => assets.push(req.url()))
  await submit(p, example)
  await p.locator('.result-file').click()
  await button(p, '生成 Word').click()
  await expect(p.locator('.doc-scroll')).toContainText('2,350')
  expect(assets.filter((s) => /\.(?:wasm|zst)$|office\.html/.test(s))).toEqual([])
  const f = await layout(p)
  await expect(f.getByText('华东订单复核', { exact: true }).first()).toBeAttached()
  const canvas = f.locator('canvas[data-page-index="0"]').first()
  // The engine paints its own glyphs. Exercise real input at the first-line text run.
  await canvas.click({ position: { x: 106, y: 115 } })
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
  await p.keyboard.insertText('（二审）')
  await expect(p.locator('.office-mark')).toBeVisible()
  await capture(p, 'office-word')
  await button(p, '返回预览').click()
  await button(p, '继续编辑').click()
  let saved = 0
  await p.route(
    '**/api/command',
    async (route) => {
      const reply = await route.fetch()
      expect(reply.ok()).toBeTruthy()
      saved++
      await route.abort('failed')
    },
    { times: 1 },
  )
  await button(p, '保存新版').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  await expect(p.locator('.doc-scroll')).toContainText('华东订单复核（二审）')
  expect(saved).toBe(1)
  const xml = officeParts(await download(p, 'docx'), (s) => s === 'word/document.xml')[
    'word/document.xml'
  ]!
  expect(xml).toContain('二审')
  expect(xml).toContain('<w:tbl>')
  await p.getByLabel('选择成果版本').selectOption('1')
  await expect(p.locator('.doc-scroll')).not.toContainText('二审')
  await p.getByText('来自 华东订单复核.md').click()
  await expect(button(p, '制作演示')).toBeVisible()
  await expect(p.locator('.doc-scroll')).toContainText('客户已确认')
  await fits(p)
  expect(
    assets.every((url) => !url.startsWith('http') || url.startsWith(new URL(p.url()).origin + '/')),
  ).toBeTruthy()
})

test('PowerPoint has real slides, editable notes and a native table after save', async ({
  desk: p,
}) => {
  await submit(p, example)
  await p.locator('.result-file').click()
  await button(p, '制作演示').click()
  const f = await layout(p)
  await f.getByText('2', { exact: true }).first().click()
  await expect(f.locator('body')).toContainText('本月结论')
  const notes = f.locator('textarea').last()
  await notes.fill('逐笔核对 2350')
  await notes.press('Tab')
  await expect(p.locator('.office-mark')).toBeVisible()
  await capture(p, 'office-slides')
  await button(p, '保存新版').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  const files = officeParts(
    await download(p, 'pptx'),
    (s) => s.endsWith('slide2.xml') || s.endsWith('notesSlide2.xml'),
  )
  expect(files['ppt/slides/slide2.xml']).toContain('<a:tbl>')
  expect(files['ppt/notesSlides/notesSlide2.xml']).toContain('逐笔核对 2350')
  const again = await layout(p)
  await again.getByText('2', { exact: true }).first().click()
  await expect(again.locator('textarea').last()).toHaveValue('逐笔核对 2350')
  await button(p, '返回预览').click()
})

test('spreadsheets can be edited freely as a separate copy while preserving the recalculation helper', async ({
  desk: p,
}) => {
  await p.getByText('分析表格').click()
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  const f = await layout(p, true)
  await expect(f.locator('body')).toContainText('E6, 0.00')
  // The sheet draws the grid in a canvas and exposes its cursor and values through ARIA.
  const frame = p.locator('.office-body iframe')
  await frame.click({ position: { x: 557, y: 249 } })
  await p.keyboard.type('50')
  await p.keyboard.press('Enter')
  await expect(f.locator('body')).toContainText('F6, 800.00')
  await capture(p, 'office-sheet')
  await button(p, '另存副本').click()
  await expect(p.locator('.office-shell')).toHaveCount(0)
  await expect(p.locator('.sheet tr').nth(8).locator('td').last()).toHaveText('2300')
  const bytes = await download(p, 'xlsx')
  const values = readWorkbook(bytes)
  expect(values[5]![4]).toBe('50')
  expect(values[12]!.slice(0, 5)).toEqual(['服务', '800', '1150', '350', '2'])
  await p.locator('.result-file').first().click()
  await expect(button(p, '修改 A102 退款 E6')).toHaveText('0')
  await expect(p.locator('.sheet tr').nth(8).locator('td').last()).toHaveText('2350')
})

test('phone reads the layout, keeps text if the engine fails and can leave the preview', async ({
  desk: p,
}) => {
  await p.setViewportSize({ width: 390, height: 812 })
  await submit(p, '/笔记 盘点.docx\n## 记录\n样本号 4271，四月留档。')
  await p.locator('.result-file').first().click()
  await expect(p.locator('.doc-scroll')).toContainText('4271')
  await fits(p)
  await p.route('**/assets/word-*.js', (route) => route.abort())
  await button(p, '排版编辑').click()
  await expect(p.locator('.office-warning')).toBeVisible()
  await p.unroute('**/assets/word-*.js')
  await button(p, '返回预览').click()
  await expect(p.locator('.doc-scroll')).toContainText('4271')
  const f = await layout(p)
  await expect(f.locator('body')).toContainText('样本号 4271')
  await capture(p, 'office-phone')
  await button(p, '返回预览').click()
  await expect(p.locator('.office-shell')).toHaveCount(0)
  await fits(p)
})
