import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import type { Locator } from '@playwright/test'
import qr from 'jsqr'

async function scan(image: Locator) {
  await expect(image).toBeVisible()
  const bitmap = await loadImage(await image.screenshot({ animations: 'disabled' }))
  const { width, height } = bitmap
  const ctx = createCanvas(width, height).getContext('2d')
  ctx.drawImage(bitmap, 0, 0)
  const read = typeof qr === 'function' ? qr : qr.default
  const result = read(ctx.getImageData(0, 0, width, height).data, width, height)
  if (!result) throw Error('Could not scan the displayed QR code')
  return result.data
}

for (const access of ['control', 'view'] as const) {
  test(
    'paired mobile ' + access + ' survives reload and stops receiving after revocation',
    async ({ desk, space, browser }) => {
      const phone = await browser.newPage({
        locale: 'zh-CN',
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        timezoneId: 'Asia/Shanghai',
      })
      try {
        await submit(desk, '/笔记 会议\n加入复盘')
        await expect(desk.locator('.result-file')).toBeVisible()
        const task = desk.url().split('#')[1]!
        await button(desk, '设置').click()
        await desk.getByRole('dialog').getByText('连接设备').click()
        const dialog = desk.getByRole('dialog')
        await button(dialog, '检查入口').click()
        await expect(dialog.getByRole('status')).toContainText('主机已通过此地址连回本机')
        await dialog.getByLabel('新设备权限').selectOption(access)
        await button(desk, '生成配对码').click()
        await expect(dialog.getByAltText('配对二维码')).toBeVisible()
        const code = await dialog.locator('code').innerText()
        const link = await scan(dialog.getByAltText('配对二维码'))
        expect(link).toBe(space.host.connectUrl + '/#pair=' + code + '&' + task)
        await phone.goto(link)
        await expect(phone.getByLabel('邀请码')).toHaveValue(code)
        expect(phone.url()).not.toContain(code)
        await phone.getByLabel('设备名称').fill('手边的手机')
        await button(phone, '申请连接').click()
        await expect(phone.locator('.verification')).toHaveText(/^\d{6}$/)
        await expect(dialog.locator('.verification')).toHaveText(
          await phone.locator('.verification').innerText(),
        )
        await expect(phone.getByLabel('工作要求')).toHaveCount(0)
        await button(dialog, '确认连接').click()
        await expect(button(phone, '展开导航')).toBeVisible()
        await expect(phone.locator('.result-file')).toBeVisible()
        expect(phone.url()).toBe(space.host.connectUrl + '/#' + task)
        await button(dialog, '已配对设备打开当前任务').click()
        const open = await scan(dialog.getByAltText('任务二维码'))
        expect(open).toBe(phone.url())
        await phone.reload()
        await expect(phone.locator('.result-file')).toBeVisible()
        if (access === 'control') {
          await submit(phone, '/提醒 记得归档')
          await expect(desk.locator('.answer').last()).toContainText('记得归档')
          await capture(phone, 'connected')
          await fits(phone)
          await phone.locator('.result-file').first().click()
          await button(phone, '编辑').click()
          await phone.getByLabel('编辑正文').fill('复盘完成')
          await button(phone, '保存').click()
          await expect(desk.locator('.result-file')).toContainText('第 2 版')
          await button(dialog, '暂停远程').click()
          await expect(phone.getByRole('heading', { name: '远程访问已暂停' })).toBeVisible()
          await button(dialog, '恢复连接').click()
          await expect(phone.getByLabel('工作要求')).toBeVisible()
        } else {
          await expect(phone.getByLabel('工作要求')).toHaveCount(0)
          await phone.locator('.result-file').click()
          await expect(phone.locator('.doc-scroll')).toContainText('加入复盘')
          await expect(button(phone, '编辑')).toHaveCount(0)
        }
        await button(dialog, '撤销').click()
        await button(dialog, '确认撤销').click()
        await expect(phone.getByText(/原连接已撤销/)).toBeVisible()
        await expect(phone.locator('.workarea')).toHaveCount(0)
        await phone.reload()
        await expect(phone.getByLabel('邀请码')).toHaveValue('')
        expect((await phone.request.get(space.host.connectUrl + '/api/home')).status()).toBe(401)
      } finally {
        await phone.close()
      }
    },
  )
}

test('small touch screens fit navigation, large inputs and a dark theme', async ({ desk: p }) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await p.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await expect(button(p, '展开导航')).toBeVisible()
  await capture(p, 'phone-dark')
  for (const [width, height] of [
    [320, 620],
    [390, 844],
    [768, 1024],
    [1024, 680],
  ] as const) {
    await p.setViewportSize({ width, height })
    await expect(button(p, width <= 760 ? '展开导航' : '收起侧栏')).toBeVisible()
    await fits(p)
  }
  await p.setViewportSize({ width: 390, height: 844 })
  await p.emulateMedia({ colorScheme: 'light' })
  await capture(p, 'phone')
  await p.locator('input[type=file]').setInputFiles({
    name: '很长的文件名-'.repeat(8) + '报告.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('正文'),
  })
  await expect(p.locator('.chip')).toBeVisible()
  await fits(p)
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('正文')
  await fits(p)
  await button(p, '展开导航').click()
  await p.getByText('搜索任务').click()
  await p.getByPlaceholder('按标题或对话原文搜索').fill('正文')
  await expect(p.getByRole('dialog').locator('.pick-row')).toHaveCount(1)
  await fits(p)
})

test('local-only host can open and close direct access from the workbench', async ({
  page: p,
  space,
}) => {
  const owner = await space.restart()
  await p.goto(space.host.url)
  await button(p, '连接设备').click()
  const dialog = p.getByRole('dialog')
  await expect(dialog.getByLabel('本机网络')).toHaveValue('127.0.0.1')
  await button(dialog, '开启局域网连接').click()
  await button(dialog, '生成配对码').click()
  await expect(dialog.getByAltText('配对二维码')).toBeVisible()
  const direct = (await owner.connections()).address
  expect(direct).toMatch(/^http:\/\/127\.0\.0\.1:/)
  await button(dialog, '关闭局域网入口').click()
  await expect(button(dialog, '开启局域网连接')).toBeVisible()
  expect((await owner.connections()).address).toBeUndefined()
})

test('two phones with the same name, a stale owner window and a missing revoke response stay distinct', async ({
  desk,
  space,
  browser,
}) => {
  const phones = await Promise.all(
    [1, 2].map(() => browser.newPage({ viewport: { width: 375, height: 780 } })),
  )
  const records: string[] = []
  const ids: string[] = []
  try {
    for (const phone of phones) {
      const invite = await space.api.manage({ kind: 'invite', access: 'control' })
      if (!('url' in invite)) throw Error()
      await phone.goto(invite.url)
      await phone.getByLabel('设备名称').fill('手边的手机')
      await button(phone, '申请连接').click()
      await expect(phone.locator('.verification')).toBeVisible()
      const record = (await space.api.connections()).devices.find((d) => d.state === 'pending')!
      ids.push(record.id)
      await space.api.manage({ kind: 'approve', deviceId: record.id, access: 'control' })
      await button(phone, '展开导航').click()
      await button(phone, '设置').click()
      const own = phone.getByText(/本设备 · 手边的手机/)
      await expect(own).toBeVisible()
      await own.click()
      await expect(phone.getByText(record.id, { exact: true })).toBeVisible()
      await fits(phone)
    }
    await button(desk, '连接设备').click()
    const list = desk.getByRole('dialog', { name: '连接设备' })
    const row = (i: number) => list.getByRole('group').filter({ hasText: ids[i]!.slice(-4) })
    const exact = ids[0]!
    await expect(row(0)).toContainText('手边的手机')
    await expect(row(1)).toContainText('手边的手机')
    await capture(desk, 'device-list')
    await button(row(0), '撤销').click()
    const review = desk.getByRole('dialog', { name: '撤销设备访问' })
    await expect(review).toContainText(exact)
    await capture(desk, 'device-review')
    await space.api.manage({
      kind: 'rename',
      deviceId: exact,
      label: '家里的手机',
      expected: { state: 'active', label: '手边的手机' },
    })
    await button(review, '确认撤销').click()
    await expect(review.getByRole('alert')).toContainText('重新核对')
    expect((await space.api.connections()).devices).toHaveLength(2)
    await button(review, '返回设备列表').click()
    await expect(row(0)).toContainText('家里的手机')
    await button(row(0), '改名').click()
    await desk.getByLabel('新设备名称').fill('通勤手机')
    await button(desk, '保存名称').click()
    await expect(row(0)).toContainText('通勤手机')
    await expect(phones[0]!.getByText(/本设备 · 通勤手机/)).toBeVisible()
    await expect(phones[1]!.getByText(/本设备 · 手边的手机/)).toBeVisible()
    await button(row(0), '撤销').click()
    let offline = true
    await desk.route('**/api/connect', async (route) => {
      if (route.request().method() === 'POST') {
        records.push(route.request().postDataJSON().deviceId)
        const reply = await route.fetch()
        expect(reply.ok()).toBe(true)
        return route.abort()
      }
      if (offline) return route.abort()
      return route.continue()
    })
    await button(review, '确认撤销').click()
    await expect(review.getByRole('alert')).toContainText('未收到回执')
    await expect(button(review, '确认撤销')).toHaveCount(0)
    offline = false
    await button(review, '重新核对').click()
    await expect(row(1)).toBeVisible()
    await expect(row(0)).toHaveCount(0)
    expect(records).toEqual([exact])
    await expect(phones[0]!.getByText(/原连接已撤销/)).toBeVisible()
    await expect(phones[1]!.getByText(/本设备 · 手边的手机/)).toBeVisible()
    expect((await space.api.connections()).devices.map((d) => d.id)).toEqual([ids[1]])
  } finally {
    await Promise.all(phones.map((p) => p.close()))
  }
})
