import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, button, capture, fits, submit } from './fixtures.ts'
import type { Page } from '@playwright/test'

// Simulate the multipart navigation a share target receives. No OS contacts,
// hardware cameras, model services or native sharing chooser are involved.
async function share(p: Page, title: string, body: string, files: string[]) {
  await expect
    .poll(() =>
      p.evaluate(
        async () =>
          (await navigator.serviceWorker.getRegistration('/receive/'))?.active?.state === 'activated',
      ),
    )
    .toBe(true)
  await p.evaluate(
    ({ title, body, files }) => {
      const form = document.createElement('form')
      form.method = 'POST'
      form.id = 'testshare'
      form.action = '/receive/'
      form.enctype = 'multipart/form-data'
      for (const [key, value] of Object.entries({ title, text: body })) {
        const input = document.createElement('input')
        input.name = key
        input.value = value
        form.append(input)
      }
      if (files.length) {
        const field = document.createElement('input')
        field.type = 'file'
        field.name = 'files'
        field.multiple = true
        form.append(field)
      }
      document.body.append(form)
    },
    { title, body, files },
  )
  // Exercise disk-backed selection with both binary bytes and non-ASCII filenames.
  const dir = mkdtempSync(join(tmpdir(), 'cw-share-'))
  try {
    if (files.length)
      await p.locator('#testshare input[type=file]').setInputFiles(
        files.map((name) => {
          const path = join(dir, name)
          writeFileSync(
            path,
            name.endsWith('.png') ? readFileSync('web/public/icon-180.png') : '列,数量\n纸,3',
          )
          return path
        }),
      )
    await p.locator('#testshare').evaluate((f) => (f as HTMLFormElement).submit())
    await p.waitForURL(/\/\?incoming=/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('offline share posts stay on device until confirmed and reload with their intended task', async ({
  desk: p,
  space,
  context,
  browserName,
}) => {
  await p.setViewportSize({ width: 390, height: 844 })
  const start = await space.send({
    kind: 'task.start',
    agentId: 'default',
    text: '/笔记 春日\n采购',
    title: '采购计划',
  })
  await p.goto(space.host.url + '/#task=' + start.taskId)
  await p.getByLabel('工作要求').fill('原来的内容')
  const manifest = await (await p.request.get(space.host.url + '/app.webmanifest')).json()
  expect(manifest.share_target.params.files[0].name).toBe('files')
  if (browserName === 'chromium') {
    const dev = await context.newCDPSession(p)
    const app = await dev.send('Page.getAppManifest')
    expect(app.errors.filter((e) => e.critical)).toEqual([])
    expect(app.data).toContain('share_target')
    await dev.detach()
  }
  let uploads = 0
  p.on('request', (r) => {
    if (r.url().includes('/api/resources?name=') && r.method() === 'POST') uploads++
  })
  await context.setOffline(true)
  try {
    await share(p, '物料清单', 'https://example.org/notes', ['物料.csv'])
    await expect(p.getByText('暂时连接不到工作台')).toBeVisible()
    await capture(p, 'share-offline')
  } finally {
    await context.setOffline(false)
  }
  await p.getByText('重新连接').click()
  const dialog = p.getByRole('dialog')
  await expect(dialog).toContainText('物料.csv')
  await dialog.getByLabel('添加到').selectOption(start.taskId!)
  await expect(dialog.getByLabel('添加到')).toHaveValue(start.taskId!)
  await p.reload()
  await expect(dialog).toContainText('物料清单')
  await expect(dialog.getByLabel('添加到')).toHaveValue(start.taskId!)
  await fits(p)
  await capture(p, 'share-in')
  expect(uploads).toBe(0)
  await button(p, '加入草稿').click()
  await expect(dialog).toHaveCount(0)
  await expect(p.getByLabel('工作要求')).toHaveValue('原来的内容\n物料清单\nhttps://example.org/notes')
  await expect(p.locator('.chip')).toContainText('物料.csv')
  expect(uploads).toBe(1)
  expect(p.url()).not.toContain('incoming')
  await p.reload()
  await expect(p.locator('.chip')).toHaveCount(1)
  await expect(p.getByText('接收分享')).toHaveCount(0)
  expect((await space.api.item(start.taskId!)).turns).toHaveLength(1)
})

test('interrupted attachments retain the share, only one browser tab can take it, and later sharing can be discarded', async ({
  desk: p,
  context,
  space,
}) => {
  await share(p, '同一分享', '凭据以外的样本文本', ['报价.csv', '需求.csv'])
  const dialog = p.getByRole('dialog')
  await expect(dialog).toContainText('需求.csv')
  await p.route('**/api/resources?*', (r) => r.abort('failed'), { times: 1 })
  await button(p, '加入草稿').click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(p.locator('.chip')).toHaveCount(0)
  const other = await context.newPage()
  await other.goto(p.url())
  await expect(other.getByRole('dialog')).toContainText('报价.csv')
  await Promise.all([p, other].map((page) => button(page, '加入草稿').click()))
  await expect
    .poll(async () => [await p.locator('.chip').count(), await other.locator('.chip').count()].sort())
    .toEqual([0, 2])
  const [winner, loser] = (await p.locator('.chip').count()) ? [p, other] : [other, p]
  await expect(loser!.getByRole('dialog')).toContainText(/已处理|不属于/)
  await expect(winner!.getByLabel('工作要求')).toHaveValue('同一分享\n凭据以外的样本文本')
  expect((await space.api.home()).tasks).toHaveLength(0)
  await loser!.close()
  await share(winner!, '后来的分享', '稍后处理', [])
  await button(winner!, '稍后').click()
  await button(winner!, '1 份分享待接收').click()
  await button(winner!, '丢弃').click()
  await expect(winner!.getByRole('dialog')).toHaveCount(0)
  await expect(winner!.getByLabel('工作要求')).not.toHaveValue(/后来的分享/)
  await submit(winner!, '/阅读')
  expect((await space.api.home()).tasks).toHaveLength(1)
})

test('binary shares keep original name and content, and sending uses only that file after a second gesture', async ({
  desk: p,
  space,
}) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await p.addInitScript(() => {
    Object.defineProperties(navigator, {
      canShare: { value: (input: ShareData) => input.files?.length === 1 },
      share: {
        value: async (input: ShareData) => {
          const file = input.files![0]!
          const data = new Uint8Array(await file.arrayBuffer())
          sessionStorage.setItem(
            'test-result',
            JSON.stringify([Object.keys(input), file.name, Array.from(data)]),
          )
        },
      },
    })
  })
  await share(p, '', '', ['参考图.png'])
  await expect(p.getByRole('dialog')).toContainText('参考图.png')
  await button(p, '加入草稿').click()
  await p.locator('.chip .file-link').click()
  await button(p, '分享原件').click()
  await expect(button(p, '打开系统分享')).toBeEnabled()
  await fits(p)
  await capture(p, 'share-out')
  expect(await p.evaluate(() => sessionStorage.getItem('test-result'))).toBeNull()
  await button(p, '打开系统分享').click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  const sent = JSON.parse(await p.evaluate(() => sessionStorage.getItem('test-result')!))
  expect(sent).toEqual([['files'], '参考图.png', Array.from(readFileSync('web/public/icon-180.png'))])
  expect((await space.api.home()).tasks).toHaveLength(0)
})

test('the offline share page uses the language selected in the workspace', async ({
  desk: p,
  context,
}) => {
  await button(p, '设置').click()
  await p.locator('.language-select select').selectOption('en')
  await button(p, 'Close').click()
  await context.setOffline(true)
  try {
    await share(p, '设置', 'Keep the original words.', [])
    await expect(p.locator('html')).toHaveAttribute('lang', 'en')
    await expect(p.getByRole('heading')).toHaveText('Can’t reach the workspace')
    await expect(p.getByRole('link', { name: 'Reconnect' })).toBeVisible()
  } finally {
    await context.setOffline(false)
  }
  await p.getByRole('link', { name: 'Reconnect' }).click()
  await expect(p.getByRole('dialog')).toContainText('设置')
  await expect(p.getByRole('dialog')).toContainText('Keep the original words.')
})
