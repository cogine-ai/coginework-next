import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
import { resolve } from 'node:path'

test.use({ configurable: true })
test('import linked guide and program, diagnose an excluded step, inspect code and run a pinned calculation', async ({
  page: p,
  space,
}) => {
  let version = ''
  const model = await chatService((req, i) => {
    if (i === 0) return { tool: 'read_skill', args: { id: 'screening', version, path: 'timing.md' } }
    if (i === 1)
      return {
        tool: 'run_skill',
        args: {
          path: 'scripts/project.mjs',
          args: ['inputs/短片.csv', '19:30', 'out/场次表.md'],
          inputs: ['短片.csv'],
          outputs: ['场次表.md'],
        },
      }
    return {
      text: JSON.stringify(req.messages).includes('末场结束于 21:53')
        ? '末场 21:53 结束。'
        : '未能确认',
    }
  })
  try {
    await space.api.changeModels(connection(model.baseUrl))
    await p.goto(space.host.url)
    await button(p, '扩展').click()
    const d = p.getByRole('dialog')
    await d.getByRole('button', { name: /^导入技能/ }).click()
    await d.locator('[webkitdirectory]').setInputFiles(resolve('examples/skills/screening'))
    await d.getByLabel('技能标识').fill('screening')
    await expect(d.getByRole('checkbox', { name: 'timing.md' })).toBeChecked()
    const program = d.getByRole('checkbox', { name: 'scripts/project.mjs' })
    await program.uncheck()
    await expect(d.locator('.skill-manifest')).toContainText('未随包提供 · scripts/project.mjs')
    await capture(p, 'skill-dependency')
    await program.check()
    await expect(d.locator('.skill-manifest')).toContainText('1 个程序入口')
    await expect(d.locator('.skill-manifest')).not.toContainText('未随包提供')
    await button(d, '保存技能').click()
    await expect(button(d, '停用放映排期')).toBeVisible()
    version = (await space.api.extensions()).entries.find((e) => e.id === 'screening')!.version!
    await button(d, '完成').click()
    await button(p, '使用方法').click()
    await p.getByRole('menuitem', { name: /放映排期/ }).click()
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: '短片.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('片名,片长,休息\n返航,78,12\n暖灯,53,4\n'),
    })
    await expect(p.locator('.chip').filter({ hasText: '短片.csv' })).toBeVisible()
    await submit(p, '安排当晚的放映，19:30 开场。')
    await expect(p.locator('.question')).toContainText('短片.csv')
    await button(p, '查看源码').click()
    await expect(p.getByLabel('程序源码')).toContainText('writeFileSync(output')
    await fits(p)
    const source = p.getByLabel('程序源码')
    await expect(source).toHaveCSS('white-space', 'pre-wrap')
    await expect(p.getByText('已导入技能', { exact: true })).toBeHidden()
    await capture(p, 'program-approval')
    await p.setViewportSize({ width: 390, height: 844 })
    await expect(source).toBeVisible()
    await fits(p)
    const widths = await source.evaluate((element) => [element.scrollWidth, element.clientWidth])
    expect(widths[0]).toBe(widths[1])
    await expect(p.locator('.question strong').first()).toBeInViewport({ ratio: 1 })
    await expect(button(p, '允许一次')).toBeInViewport({ ratio: 1 })
    await capture(p, 'program-approval-phone')
    const settings = await p.context().newPage()
    await settings.goto(space.host.url)
    await button(settings, '设置').click()
    const language = settings.locator('.language-select select')
    await language.selectOption('en')
    await expect(p.getByLabel('Source code')).toBeVisible()
    await expect(p.locator('.question strong').first()).toBeInViewport({ ratio: 1 })
    await expect(button(p, 'Allow once')).toBeInViewport({ ratio: 1 })
    await expect(button(p, 'Decline')).toBeInViewport({ ratio: 1 })
    await fits(p)
    await capture(p, 'program-approval-phone-en')
    await language.selectOption('auto')
    await settings.close()
    await button(p, '关闭自动换行').click()
    await expect(source).toHaveCSS('white-space', 'pre')
    await p.setViewportSize({ width: 1440, height: 900 })
    await button(p, '收起源码').click()
    await button(p, '允许一次').click()
    await expect(p.locator('.answer')).toContainText('21:53')
    await expect(p.locator('.exchange')).toContainText('场次表.md')
    expect(model.calls.length).toBe(3)
  } finally {
    await model.close()
  }
})
