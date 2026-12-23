import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, button, expect, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('a narrow client reconnects at a real decision, compares immutable snapshots and observes the host receipt', async ({
  page: desk,
  space,
  browser,
}) => {
  const provider = await chatService((req, i) => {
    if (!i) return { tool: 'read_material', args: { source: 'kiln/log.md' } }
    if (i === 1) return { tool: 'ask_user', args: { question: '哪一架冷却？' } }
    if (i === 2 && JSON.stringify(req.messages).includes('琉璃架'))
      return {
        tool: 'write_document',
        args: { name: 'log.md', target: 'kiln/log.md', body: '冷却位置 琉璃架\n批次 Z6' },
      }
    return { text: '记录已整理，等待写回。' }
  })
  const context = await browser.newContext({
    viewport: { width: 360, height: 730 },
    hasTouch: true,
    isMobile: true,
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    const dir = join(space.materials, 'pottery'),
      path = join(dir, 'kiln/log.md')
    mkdirSync(join(dir, 'kiln'), { recursive: true })
    writeFileSync(path, '冷却位置 旧架\n批次 Z6\n')
    const root = await space.api.addRoot(dir)
    const taskId = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [root.id],
        text: '和我确认冷却位置后直接写回 kiln/log.md 原件，保留批次。',
      })
    ).taskId!
    await desk.goto(space.host.url + '/#task=' + taskId)
    await expect(desk.getByLabel('回答问题')).toBeVisible()
    const invitation = await space.api.manage({ kind: 'invite', access: 'control' })
    if (!('url' in invitation)) throw Error()
    const phone = await context.newPage()
    await phone.goto(invitation.url + '&task=' + taskId)
    await button(phone, '申请连接').click()
    await expect(phone.locator('.verification')).toBeVisible()
    const device = (await space.api.connections()).devices[0]!
    await space.api.manage({ kind: 'approve', deviceId: device.id, access: 'control' })
    await expect(phone.getByLabel('回答问题')).toBeVisible()
    await phone.reload()
    const todo = phone.getByRole('navigation', { name: '当前可办事项' })
    await expect(todo).toContainText('在此回复')
    await expect(todo).toContainText('kiln/log.md')
    await todo.getByRole('button').click()
    await expect(phone.locator('.question')).toBeFocused()
    await phone.getByLabel('回答问题').fill('放在琉璃架')
    await button(phone, '回复').click()
    await expect(todo).toContainText('写回需主机确认')
    await phone.reload()
    await todo.getByRole('button').click()
    await expect(phone.locator('.original-change')).toBeFocused()
    await expect(button(phone, '审阅改动')).toHaveCount(0)
    await expect(button(phone, '确认应用到原件')).toHaveCount(0)
    writeFileSync(path, '冷却位置 旧架\n批次 Z6\n复查时间 午后\n')
    await button(phone, '对比原件快照与改稿').click()
    const patch = phone.getByLabel('差异正文')
    await expect(patch).toContainText('旧架')
    await expect(patch).toContainText('琉璃架')
    await expect(patch).not.toContainText('复查时间')
    await fits(phone)
    await capture(phone, 'handoff-diff')
    await button(desk, '审阅改动').click()
    await expect(desk.getByLabel('差异正文')).toContainText('复查时间')
    await button(desk, '确认应用到原件').click()
    await expect(phone.locator('.original-change')).toContainText('已应用并读回')
    await expect(todo).toHaveCount(0)
    expect(readFileSync(path, 'utf8')).toBe('冷却位置 琉璃架\n批次 Z6\n复查时间 午后\n')
    await fits(phone)
    await capture(phone, 'handoff-applied')
  } finally {
    await context.close()
    await provider.close()
  }
})

test('assistant settings edit and remove a scoped exception without changing personal defaults', async ({
  desk,
  space,
}) => {
  const path = join(space.materials, 'clay')
  mkdirSync(path)
  const root = await space.api.addRoot(path)
  const open = async () => {
    await button(desk, '我的助手').click()
    const dialog = desk.getByRole('dialog')
    await button(dialog, '编辑 小知').click()
    await dialog.locator('.scope-editor summary').click()
    return dialog
  }
  const dialog = await open()
  await button(dialog, '添加偏好').click()
  await dialog.getByLabel('偏好内容').fill('附上窑炉号')
  await dialog.getByLabel('适用范围').selectOption('project/' + root.id)
  await dialog.locator('input[type=date]').fill('2020-03-01')
  await expect(dialog.locator('legend')).toContainText('已过期')
  await button(dialog, '保存').click()
  await expect
    .poll(async () => (await space.api.home()).agents[0]?.conditions?.[0]?.preference)
    .toBe('附上窑炉号')
  await desk.reload()
  const again = await open()
  await expect(again.getByLabel('偏好内容')).toHaveValue('附上窑炉号')
  await button(again, '删除偏好 1').click()
  await button(again, '保存').click()
  await expect.poll(async () => (await space.api.home()).agents[0]?.conditions).toBeUndefined()
  expect((await space.api.home()).agents[0]?.memory).toBe('')
})

test('stale input during confirmation offers a targeted recompute, replaces the old control and requires a fresh diff', async ({
  page,
  space,
}) => {
  const provider = await chatService((req, i) => {
    if (i === 0) return { tool: 'read_material', args: { source: 'rack.csv' } }
    if (i === 1 || i === 4)
      return { tool: 'read_material', args: { source: i === 1 ? 'unit.md' : '1' } }
    if (i === 2 || i === 5) {
      const fresh = i === 5 && JSON.stringify(req.messages).includes('长架')
      return {
        tool: 'write_document',
        args: {
          name: 'unit.md',
          target: 'unit.md',
          body: '配件 C88\n区域 ' + (fresh ? '长架' : '东角'),
        },
      }
    }
    return { text: '核对完成，请审阅。' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    const dir = join(space.materials, 'storage'),
      file = join(dir, 'unit.md'),
      table = join(dir, 'rack.csv')
    mkdirSync(dir)
    const before = '配件 C88\n区域 未定\n'
    writeFileSync(file, before)
    writeFileSync(table, '配件,区域\nC88,东角\nX20,后门\n')
    const root = await space.api.addRoot(dir)
    const taskId = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [root.id],
        text: '根据 rack.csv 的最新值，把 C88 的区域写回 unit.md 原件。',
      })
    ).taskId!
    await page.goto(space.host.url + '/#task=' + taskId)
    await button(page, '审阅改动').click()
    await expect(page.getByLabel('差异正文')).toContainText('东角')
    writeFileSync(table, '配件,区域\nC88,长架\nX20,东角\n')
    await button(page, '确认应用到原件').click()
    await expect(page.locator('.original-change [role=alert]')).toContainText('rack.csv')
    expect(readFileSync(file, 'utf8')).toBe(before)
    await button(page, '按新资料重算这份改稿').click()
    await expect(page.locator('.original-change')).toHaveCount(2)
    await expect(page.locator('.original-change').first()).toContainText('历史记录')
    await expect(button(page, '确认应用到原件')).toHaveCount(0)
    await expect(button(page, '审阅改动')).toHaveCount(1)
    await button(page, '审阅改动').click()
    await expect(page.getByLabel('差异正文')).toContainText('长架')
    await expect(page.getByLabel('差异正文')).not.toContainText('东角')
    expect(readFileSync(file, 'utf8')).toBe(before)
    await expect(button(page, '确认应用到原件')).toBeInViewport({ ratio: 0.95 })
    await capture(page, 'recheck')
    await button(page, '确认应用到原件').click()
    await expect.poll(() => readFileSync(file, 'utf8')).toBe('配件 C88\n区域 长架\n')
    await expect.poll(async () => (await space.api.item(taskId)).task.outcome?.state).toBe('delivered')
    await page.reload()
    await expect(button(page, '查看撤销差异')).toBeVisible()
    await expect(button(page, '审阅改动')).toHaveCount(0)
    await fits(page)
  } finally {
    await provider.close()
  }
})
