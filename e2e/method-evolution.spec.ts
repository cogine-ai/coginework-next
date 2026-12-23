import { test, button, expect, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('a method correction can be tried in isolation before the original proposal is adopted', async ({
  page: p,
  space,
}) => {
  const name = '标签排序'
  const service = await chatService((req, i) => {
    if (!i) return { text: '柳橙' }
    if (i === 1)
      return {
        tool: 'save_method',
        args: {
          name,
          description: '为标签加系列',
          instructions: '先写系列，再写名称。系列未提供则写单品。',
        },
      }
    if (JSON.stringify(req.messages).includes('乌梅')) return { text: '单品 · 乌梅' }
    return { text: '保存结果见方法卡。' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    const methodId = (
      await space.send({
        kind: 'method.save',
        agentId: 'default',
        revision: 0,
        name,
        description: '只看名称',
        instructions: '只写名称。',
        enabled: true,
      })
    ).entityId!
    const taskId = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        methodId,
        methodRevision: 1,
        text: '标签上写的是柳橙。',
      })
    ).taskId!
    await p.goto(space.host.url + '/#task=' + taskId)
    await expect(p.locator('.answer').last()).toContainText('柳橙')
    await submit(p, '更新正在用的方法。以后先写系列，没有系列就写单品。')
    await expect(p.locator('.question')).toContainText('− 只写名称')
    const proposal = p.getByLabel('拟更新的方法内容')
    await expect(proposal).toContainText('用途')
    await expect(proposal).toContainText('执行说明')
    await expect(proposal.locator('.removed')).toHaveText(['− 只看名称', '− 只写名称。'])
    await expect(proposal.locator('.added')).toHaveText([
      '+ 为标签加系列',
      '+ 先写系列，再写名称。系列未提供则写单品。',
    ])
    const reopened = await space.restart()
    await p.reload()
    await button(p, '先拿另一份材料试用').click()
    await p.getByLabel('试用要求和材料').fill('标签上只写了乌梅。')
    await button(p, '开始独立试用').click()
    await expect(p.locator('.answer').last()).toContainText('单品 · 乌梅')
    await p.getByRole('button', { name: /试用.*标签排序.*返回原任务/ }).click()
    await expect(p.locator('.question')).toContainText('第 1 版')
    // Return from an independent trial with the keyboard open. Dismissing
    // it can reveal the last action without a scroll event.
    await p.setViewportSize({ width: 370, height: 640 })
    const viewport = p.locator('.thread-scroll')
    await viewport.evaluate((el) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - 132
    })
    const jump = button(p, '跳到最新消息')
    await expect(jump).toBeVisible()
    const anchor = await viewport.evaluate((el) => el.scrollTop)
    await p.setViewportSize({ width: 370, height: 661 })
    await expect(jump).toBeVisible()
    expect(await viewport.evaluate((el) => el.scrollTop)).toBeCloseTo(anchor, 0)
    await p.setViewportSize({ width: 370, height: 740 })
    await expect
      .poll(() => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThan(78)
    await expect(jump).toBeHidden()
    await fits(p)
    await button(p, '确认更新方法').scrollIntoViewIfNeeded()
    await capture(p, 'method-proposal')
    await button(p, '确认更新方法').click()
    await expect(p.locator('.question')).toContainText('已保存「标签排序」第 2 版')
    await expect(p.locator('.question').getByText(/已保存「标签排序」第 2 版/)).toHaveCount(1)
    await expect(p.locator('.question')).not.toContainText('允许一次')
    await expect(proposal).toBeHidden()
    await capture(p, 'method-saved')
    await p.getByText('查看当时的改动').click()
    await expect(proposal).toBeVisible()
    const done = (await reopened.item(taskId)).turns.at(-1)!
    expect(done.requests[0]?.methodChange?.saved?.id).toBe(methodId)
  } finally {
    await service.close()
  }
})
