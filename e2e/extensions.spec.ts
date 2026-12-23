import { httpTools } from '../test/fixtures/mcp-http.ts'
import { resolve } from 'node:path'
import { test, button, expect, capture, fits, submit } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })

test('install a skill and one MCP tool without restarting, then use both in an approved turn', async ({
  page: p,
  space,
}) => {
  const service = await chatService((req, i) => {
    if (i === 0) return { tool: 'mcp_catalog', args: { server: 'math' } }
    const result = req.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? ''
    if (i === 1) {
      const version = /"version":"([0-9a-f]{16})"/.exec(result)?.[1]
      return {
        tool: 'mcp_call',
        args: { server: 'math', tool: 'sum', version, parameters: '{"a":287,"b":313}' },
      }
    }
    return { text: result.includes('600') ? '已核对，合计为 600。' : '没有读到结果' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await button(p, '扩展').click()
    const d = p.getByRole('dialog')
    await d.getByRole('button', { name: /^导入技能/ }).click()
    await d.getByLabel('技能文件').setInputFiles({
      name: 'SKILL.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        '---\nname: 复核合计\ndescription: 核实金额\n---\n用数学工具交叉检查各项费用。',
      ),
    })
    await expect(d.getByLabel('技能内容')).toHaveValue(/数学工具/)
    await d.getByLabel('技能标识').fill('check-sum')
    await button(d, '保存技能').click()
    await button(d, '停用复核合计').click()
    await button(d, '启用复核合计').click()
    await d.getByRole('button', { name: /^添加 MCP 服务/ }).click()
    await d.getByLabel('传输方式').selectOption('stdio')
    await d.getByLabel('服务标识').fill('math')
    await d.getByLabel('用途').fill('计算金额')
    await d.getByLabel('可执行文件').fill(process.execPath)
    await d.getByLabel('启动参数').fill(resolve('examples/connector.mjs'))
    await button(d, '运行并读取工具').click()
    await d.getByLabel('sum', { exact: true }).check()
    await expect(d.getByLabel('preview')).not.toBeChecked()
    await button(d, '启用所选工具').click()
    await expect(button(d, '停用math')).toBeVisible()
    await capture(p, 'extensions')
    await fits(p)
    await button(d, '完成').click()
    await button(p, '使用方法').click()
    await p.getByRole('menuitem', { name: /复核合计/ }).click()
    await submit(p, '请核对 287 与 313 两笔费用')
    await expect(button(p, '允许一次')).toBeVisible()
    expect(service.calls[0]!.messages[0]?.content).toContain('交叉检查各项费用')
    expect(service.calls[0]!.tools?.map((t) => t.function.name)).not.toContain('read_skill')
    expect(service.calls[1]!.messages.at(-1)?.content).not.toContain('uppercase')
    await capture(p, 'tool-approval')
    await button(p, '允许一次').click()
    await expect(p.locator('.answer')).toContainText('合计为 600')
    await expect(p.locator('.method-badge')).toContainText('复核合计')
    await button(p, '扩展').click()
    await d.getByText('计算金额', { exact: true }).click()
    await expect(d).toContainText('每次调用前确认')
    await button(d, '移除连接').click()
    await button(d, '确认移除').click()
    await expect(button(d, '停用math')).toHaveCount(0)
    await p.reload()
    await p.locator('.source-records summary').click()
    await p
      .locator('.source-records')
      .getByRole('button', { name: /math \/ sum/ })
      .click()
    await expect(p.locator('.doc-scroll')).toContainText('600')
    await fits(p)
    expect((await space.api.extensions()).entries.map((s) => s.name)).toEqual(['复核合计'])
  } finally {
    await service.close()
  }
})

test('a temporary HTTP credential can be renewed, and a stalled connector can be removed immediately', async ({
  desk: p,
  space,
}) => {
  const service = await httpTools()
  try {
    const d = p.getByRole('dialog')
    await button(p, '扩展').click()
    await d.getByRole('button', { name: /^添加 MCP 服务/ }).click()
    await d.getByLabel('服务标识').fill('stock')
    await d.getByLabel('用途').fill('核对仓库')
    await d.getByLabel('服务地址').fill(service.url)
    await d.getByLabel(/仅本次启动/).check()
    const entry = d.getByLabel('临时访问令牌')
    await expect(entry).toHaveAttribute('type', 'password')
    await entry.fill('test-token-first')
    await button(d, '读取工具').click()
    await d.getByLabel('inventory', { exact: true }).check()
    await button(d, '启用所选工具').click()
    await expect(d).toContainText('临时令牌已启用')
    await d.getByText('核对仓库', { exact: true }).click()
    await expect(d).toContainText('读取库存')
    await button(d, '清除令牌').click()
    await expect(entry).toHaveValue('')
    await expect(d.getByText('读取库存')).toHaveCount(0)
    await capture(p, 'credential')
    await entry.fill('test-token-second')
    await button(d, '使用令牌').click()
    await expect(d).toContainText('读取库存')
    await button(d, '返回').click()
    expect(await p.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
      'test-token',
    )
    const count = service.listed
    service.set('stall')
    await d.getByText('核对仓库', { exact: true }).click()
    await expect.poll(() => service.listed).toBeGreaterThan(count)
    await expect(d).toContainText('正在读取工具')
    await button(d, '移除连接').click()
    await button(d, '确认移除').click()
    await expect(d).not.toContainText('核对仓库')
    expect((await space.api.extensions()).entries.some((e) => e.id === 'stock')).toBe(false)
    expect(service.calls).toBe(0)
  } finally {
    await service.close()
  }
})

test('install a folder, exclude a template and only load the pinned reference on demand', async ({
  page: p,
  space,
}) => {
  const service = await chatService((req, i) => {
    if (!i) {
      const version = /monthly-close version=([0-9a-f]{16})/.exec(JSON.stringify(req.messages))?.[1]
      return {
        tool: 'read_skill',
        args: { id: 'monthly-close', version, path: 'references/refunds.md' },
      }
    }
    const result = req.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? ''
    return { text: result.includes('R-042') ? '按 R-042 使用实际到账日。' : '资料不全' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await button(p, '扩展').click()
    const d = p.getByRole('dialog')
    await d.getByRole('button', { name: /^导入技能/ }).click()
    await d.locator('[webkitdirectory]').setInputFiles(resolve('examples/skills/monthly-close'))
    await expect(d.getByLabel('技能标识')).toHaveValue('monthly-close')
    await d.getByRole('checkbox', { name: 'templates/review.csv' }).uncheck()
    await expect(d).toContainText('已选 1 / 2')
    await d
      .locator('.skill-documents .line')
      .filter({ hasText: 'references/refunds.md' })
      .getByText('预览', { exact: true })
      .click()
    await expect(d.getByText(/本示例遵循样例规则/)).toBeVisible()
    await fits(p)
    await capture(p, 'skill-folder')
    await button(d, '保存技能').click()
    await expect(button(d, '停用月结复核')).toBeVisible()
    await expect(d).toContainText('1 份参考资料')
    const { existsSync } = await import('node:fs')
    expect(existsSync(resolve(space.root, 'skills/monthly-close/templates/review.csv'))).toBe(false)
    await button(d, '完成').click()
    await button(p, '使用方法').click()
    await p.getByRole('menuitem', { name: /月结复核/ }).click()
    await submit(p, '哪天算作退款？')
    await expect(p.locator('.answer')).toContainText('按 R-042')
    expect(service.calls).toHaveLength(2)
    expect(JSON.stringify(service.calls[0]?.messages)).not.toContain('R-042')
    expect(JSON.stringify(service.calls[1]?.messages)).toContain('R-042')
  } finally {
    await service.close()
  }
})
