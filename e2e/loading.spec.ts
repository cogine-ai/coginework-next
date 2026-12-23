import { test, button, expect, submit, fits } from './fixtures.ts'

test('a missing lazy panel and missing markdown leave the phone draft, navigation and sending available', async ({
  space,
  page: p,
}) => {
  await p.setViewportSize({ width: 390, height: 800 })
  const loaded: string[] = []
  p.on('request', (req) => {
    if (req.resourceType() === 'script') loaded.push(new URL(req.url()).pathname)
  })
  await p.route(/\/assets\/(?:Settings|Markdown)-[^/]+\.js/, (r) => r.abort())
  await p.goto(space.host.url)
  const composer = p.getByLabel('工作要求')
  const draft = '/笔记 交接\n明日检查原件'
  await composer.fill(draft)
  expect(
    loaded.some((path) => /\/(Settings|Agents|Schedules|ImportBackup|Extensions)-/.test(path)),
  ).toBe(false)
  await button(p, '展开导航').click()
  await button(p, '设置').click()
  await expect(p.getByRole('dialog', { name: '此面板暂时无法打开' })).toBeVisible()
  await button(p, '继续工作').click()
  if (await button(p, '展开导航').isVisible()) await button(p, '展开导航').click()
  await button(p, '我的助手').click()
  await expect(p.getByRole('dialog')).toContainText('小知')
  await button(p, '关闭').click()
  if (await button(p, '收起侧栏').isVisible()) await button(p, '收起侧栏').click()
  await expect(composer).toHaveValue(draft)
  await submit(p, draft)
  await expect.poll(async () => (await space.api.home()).tasks[0]?.status).toBe('done')
  await expect(p.locator('.answer .plain').first()).toBeVisible()
  await fits(p)
  await expect(composer).toBeEnabled()
  expect(loaded.some((path) => /\/Markdown-/.test(path))).toBe(true)
})
