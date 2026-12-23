import { test, button, expect, capture, fits, submit } from './fixtures.ts'
import { printJob } from '../test/fixtures/print-job.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
import { join } from 'node:path'

test.use({ configurable: true })

test('a later question and a reload preserve a paused check and one-click read of the same sheet', async ({
  page: p,
  space,
}) => {
  const sheet = printJob(join(space.root, 'press.json'), 'offline', 'AR-176')
  const view = await space.api.extensions()
  await space.api.manageExtensions({ kind: 'connector', revision: view.revision, config: sheet.config })
  const info = await space.api.manageExtensions({ kind: 'list', id: 'pressroom' })
  const version = info.tools!.find((t) => t.name === 'sheet')!.version
  const provider = await chatService((_, i) =>
    !i
      ? {
          tool: 'mcp_call',
          args: {
            server: 'pressroom',
            tool: 'sheet',
            version,
            parameters: JSON.stringify({ id: sheet.id }),
          },
        }
      : { text: i === 1 ? '这张印单暂未查回。' : '短边为 21 厘米。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto(space.host.url)
    await submit(p, '查印务室昨天的订单，掉线就等恢复。')
    const panel = p.getByLabel('续办 AR-176')
    await expect(panel).toContainText('服务离线')
    await button(panel, '暂停等待').click()
    await submit(p, 'A4 纸的短边是多长？')
    await expect(p.getByText('短边为 21 厘米。')).toBeVisible()
    await p.reload()
    await expect(panel).toContainText('已暂停')
    await button(panel, '恢复等待').click()
    sheet.save({ online: true })
    await button(panel, '查回原单').click()
    await expect(panel).toContainText('已查回原单')
    await fits(p)
    await capture(p, 'reconnected-sheet')
    await button(panel, '查看查回记录').click()
    await expect(p.getByRole('complementary', { name: '资料和成果' })).toContainText('AR-176')
    await button(p, '收起资料栏').click()
    await button(panel, '接受结果并结束').click()
    await expect(button(panel, '查回原单')).toHaveCount(0)
    expect(sheet.events().map((r) => r.args.id)).toEqual(['AR-176', 'AR-176'])
    expect(provider.calls.length).toBe(3)
  } finally {
    await provider.close()
  }
})
