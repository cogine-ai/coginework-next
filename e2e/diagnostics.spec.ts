import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, button, submit, expect, fits, capture } from './fixtures.ts'
import { connection, chatService } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })

test('an owner sees queued work become a verified delivery and can export a content-free trace', async ({
  desk: p,
  space,
}) => {
  const gate = Promise.withResolvers<void>()
  const server = await chatService((_, i) => {
    if (i === 0) return { text: '开始核对原文', hold: gate.promise, tail: '完毕' }
    if (i === 1)
      return { tool: 'write_document', args: { name: '内部信息.md', body: '个人原文 #7050281' } }
    return { text: '私人回答已保存' }
  })
  try {
    await space.api.changeModels(connection(server.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '核对这一周的工作')
    await expect(p.getByText('开始核对原文', { exact: true })).toBeVisible()
    await button(p, '运行记录').click()
    const dialog = p.getByRole('dialog', { name: '运行记录' })
    await expect(dialog).toContainText('主机首次看到回答文字')
    await button(dialog, '关闭').click()
    await p.getByLabel('工作要求').fill('私人输入，保存为文件')
    await button(p, '加入队列').click()
    await p.locator('.queue').getByRole('button', { name: '运行记录' }).click()
    await expect(dialog).toContainText('排队中')
    gate.resolve()
    await expect(dialog).toContainText('保存成果 · 第 1 版')
    await expect(dialog).toContainText('已完成 · 第 1 次尝试')
    await expect(dialog).toContainText('写文档 · 完成')
    await fits(p)
    await capture(p, 'run-trace')
    await p.setViewportSize({ width: 375, height: 780 })
    await fits(p)
    await capture(p, 'trace-phone')
    const [download] = await Promise.all([
      p.waitForEvent('download'),
      button(dialog, '下载运行记录').click(),
    ])
    const raw = readFileSync(await download.path(), 'utf8')
    expect(raw).not.toMatch(/私人|内部信息|个人原文|7050281|127\.0|\.md|secret/)
    const data = JSON.parse(raw)
    expect(data.queueMs).toBeGreaterThanOrEqual(0)
    expect(data.firstTextMs).toBeGreaterThanOrEqual(0)
    expect(data.firstTextMs).toBeLessThanOrEqual(data.elapsedMs)
    expect(data.firstEvidenceMs).toBeGreaterThanOrEqual(0)
    expect(data.firstEvidenceMs).toBeLessThanOrEqual(data.elapsedMs)
    expect(data.decisions).toBe(0)
    expect(data.repeatedFailures).toBe(0)
    for (const line of await dialog.locator('time').all()) {
      expect(
        await line.evaluate(
          (e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().height < 24,
        ),
      ).toBe(true)
    }
    expect(data.status).toBe('done')
    if (process.env.CW_EVIDENCE)
      await download.saveAs(join(process.env.CW_EVIDENCE, 'web', 'trace.json'))
    await button(dialog, '关闭').click()
    await expect(p.getByText('私人回答已保存', { exact: true })).toBeVisible()
  } finally {
    gate.resolve()
    await server.close()
  }
})
