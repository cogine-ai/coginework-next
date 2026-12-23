import type { Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { test, expect, button, capture, fits } from './fixtures.ts'

const paste = (page: Page, text: string) =>
  page.getByLabel('工作要求').evaluate((el, value) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', value)
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: clipboardData })
    el.dispatchEvent(event)
    return event.defaultPrevented
  }, text)
const large = '请核实以下原始材料：\r\n' + '单号：A101，北京🎵 收到 250 元。\r\n'.repeat(600)
test('long pasted text stays in its draft, keeps the caret, uploads exact bytes on send and survives network failure', async ({
  desk: p,
  space,
}) => {
  const input = p.getByLabel('工作要求')
  // Establish the actual text and caret before dispatching a synthetic
  // paste. A failed initial insertion is distinct from losing a draft.
  await input.click()
  await expect(input).toBeFocused()
  await input.fill('/阅读 ')
  await expect(input).toHaveValue('/阅读 ')
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 2))
  expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(2)
  const uploads: string[] = []
  p.on('request', (req) => {
    if (req.url().includes('/api/resources?')) uploads.push(req.url())
  })
  expect(await paste(p, large)).toBe(true)
  await expect(input).toHaveValue('/阅读 ')
  expect(await input.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(2)
  expect(await paste(p, large)).toBe(true)
  await button(p, '移除 粘贴的文本-2.txt').click()
  await p.reload()
  await expect(button(p, '预览 粘贴的文本.txt')).toBeVisible()
  expect(uploads).toHaveLength(0)
  await p.route('**/api/resources?*', (r) => r.abort(), { times: 1 })
  await button(p, '发送').click()
  await expect(p.locator('.composer-error')).toBeVisible()
  await expect(button(p, '预览 粘贴的文本.txt')).toBeVisible()
  expect((await space.api.home()).tasks).toHaveLength(0)
  await button(p, '发送').click()
  await expect(p.locator('.human')).toContainText('粘贴的文本.txt')
  const item = await space.api.item((await space.api.home()).tasks[0]!.id)
  expect(item.turns[0]?.files).toHaveLength(1)
  expect(Buffer.from(await space.api.download(item.turns[0]!.files[0]!)).toString('utf8')).toEqual(
    large,
  )
  expect(uploads).toHaveLength(2)
})
test('tabular paste previews in place, can return to the caret and produces a recalculable workbook', async ({
  desk: p,
}) => {
  const table = readFileSync('examples/materials/orders.csv', 'utf8').trimEnd().replaceAll(',', '\t')
  const input = p.getByLabel('工作要求')
  await input.fill('前后')
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 1))
  expect(await paste(p, large)).toBe(false)
  await input.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 1))
  expect(await paste(p, table)).toBe(true)
  const view = button(p, '预览 粘贴的表格.tsv')
  await view.click()
  await expect(p.getByRole('dialog')).toContainText('7 行 × 5 列')
  await expect(p.getByRole('dialog')).toContainText('A104')
  await fits(p)
  await capture(p, 'paste-table')
  await button(p, '插回输入框').click()
  await expect(input).toHaveValue('前' + table + '后')
  await expect(view).toHaveCount(0)
  await input.fill('/表格 华东')
  expect(await paste(p, table)).toBe(true)
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('2,350.00')
})

test('a spreadsheet copy with a picture keeps its cells, and a late upload cannot send an edited draft', async ({
  desk: p,
  space,
}) => {
  await p.getByLabel('工作要求').evaluate((el) => {
    const data = new DataTransfer()
    data.setData('text/plain', '客户\t余额\n张三\t100')
    data.setData('text/html', '<table><tr><td>客户</td></tr></table>')
    data.items.add(new File(['fixture'], 'preview.png', { type: 'image/png' }))
    const event = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'clipboardData', { value: data })
    el.dispatchEvent(event)
  })
  await expect(button(p, '预览 粘贴的表格.tsv')).toBeVisible()
  await expect(button(p, '移除 preview.png')).toHaveCount(0)
  const gate = Promise.withResolvers<void>(),
    seen = Promise.withResolvers<void>()
  await p.route(
    '**/api/resources?*',
    async (route) => {
      seen.resolve()
      await gate.promise
      await route.continue()
    },
    { times: 1 },
  )
  try {
    await button(p, '发送').click()
    await seen.promise
    await p.getByLabel('工作要求').fill('先不要发送')
    gate.resolve()
    await expect(p.getByText(/草稿已经修改/)).toBeVisible()
    await expect(p.getByLabel('工作要求')).toHaveValue('先不要发送')
    await expect(button(p, '预览 粘贴的表格.tsv')).toBeVisible()
    expect((await space.api.home()).tasks).toHaveLength(0)
  } finally {
    gate.resolve()
  }
})

test('an attachment still uploading when switching tasks rejoins the right draft after newer edits', async ({
  desk: p,
}) => {
  const input = p.getByLabel('工作要求')
  await input.fill('/笔记 一月记录\n继续编辑')
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('一月记录')
  await input.fill('本轮备注')
  const begun = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await p.route(
    '**/api/resources?*',
    async (route) => {
      const response = await route.fetch()
      begun.resolve()
      await release.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  try {
    await p.getByLabel('添加文件', { exact: true }).setInputFiles('examples/materials/orders.csv')
    await begun.promise
    await button(p, '新建任务').click()
    await input.fill('另一个草稿')
    await expect(p.locator('.attachments')).toHaveCount(0)
    await p.locator('.nav-task').filter({ hasText: '一月记录' }).click()
    await expect(input).toHaveValue('本轮备注')
    await input.fill('返回后继续修改')
    await expect(button(p, '发送')).toBeDisabled()
    release.resolve()
    await expect(button(p, '移除 orders.csv')).toBeVisible()
    await expect(input).toHaveValue('返回后继续修改')
    await button(p, '新建任务').click()
    await expect(input).toHaveValue('另一个草稿')
    await expect(button(p, '移除 orders.csv')).toHaveCount(0)
    await p.reload()
    await p.locator('.nav-task').filter({ hasText: '一月记录' }).click()
    await expect(input).toHaveValue('返回后继续修改')
    await expect(button(p, '移除 orders.csv')).toBeVisible()
  } finally {
    release.resolve()
  }
})

test('batch upload failure cannot leave a partial attachment set, including while another draft is open', async ({
  desk: p,
}) => {
  const input = p.getByLabel('工作要求')
  await input.fill('/笔记 保留我\n账号设置')
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('保留我')
  const files = p.getByLabel('添加文件', { exact: true })
  await input.fill('/阅读')
  await p.route('**/api/resources?name=next_month.csv', (r) => r.abort('failed'), { times: 1 })
  const both = ['examples/materials/orders.csv', 'examples/next_month.csv']
  await files.setInputFiles(both)
  await expect(p.locator('.composer-error')).toBeVisible()
  await expect(button(p, '移除 orders.csv')).toHaveCount(0)
  await expect(input).toHaveValue('/阅读')
  const begun = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  await p.route(
    '**/api/resources?name=next_month.csv',
    async (route) => {
      const response = await route.fetch()
      begun.resolve()
      await release.promise
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  try {
    await files.setInputFiles(both)
    await begun.promise
    await button(p, '新建任务').click()
    await input.fill('无附件')
    const sent = p.waitForResponse((r) => r.url().endsWith('name=next_month.csv'))
    release.resolve()
    await sent
    await expect
      .poll(() =>
        p.evaluate(
          () =>
            Object.entries(sessionStorage).filter(
              ([k, v]) => k.includes('.draft.') && String(v).includes('next_month.csv'),
            ).length,
        ),
      )
      .toBe(1)
    await expect(button(p, '移除 orders.csv')).toHaveCount(0)
    await expect(input).toHaveValue('无附件')
    await p.locator('.nav-task').filter({ hasText: '保留我' }).click()
    await expect(button(p, '移除 orders.csv')).toBeVisible()
    await expect(button(p, '移除 next_month.csv')).toBeVisible()
    await expect(input).toHaveValue('/阅读')
  } finally {
    release.resolve()
  }
})
