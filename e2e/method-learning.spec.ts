import { test, expect, button, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
test.use({ configurable: true })
test('compare a repeated correction, try a different example and restore without erasing the comparison', async ({
  page,
  space,
}) => {
  const before = '先写楼层，再写展品',
    after = '先写展品，再写楼层'
  const model = await chatService((req) => {
    const packet = JSON.stringify(req.messages)
    if (packet.includes('corrections'))
      return {
        text: JSON.stringify({
          before,
          after,
          criterion: '展品需要出现在楼层前面。',
          sample: '木印在三楼。',
        }),
      }
    if (packet.includes('木印')) return { text: '三楼 · 木印' }
    if (packet.includes('草图')) return { text: packet.includes(after) ? '草图 · 西楼' : '西楼 · 草图' }
    return { text: '贝壳 · 一楼' }
  })
  try {
    await space.api.changeModels(connection(model.baseUrl))
    const id = (
      await space.send({
        kind: 'method.save',
        agentId: 'default',
        revision: 0,
        enabled: true,
        name: '展览指引',
        description: '每件展品的楼层',
        instructions: before + '。各条独立成行。',
      })
    ).entityId!
    let source = ''
    for (const item of ['一楼有贝壳', '二楼有玉佩']) {
      source = (await space.send({ kind: 'task.start', agentId: 'default', methodId: id, text: item }))
        .taskId!
      await expect.poll(async () => (await space.api.item(source)).task.status).toBe('done')
      await space.send({ kind: 'task.send', taskId: source, text: '顺序错了，请改为' + after })
      await expect.poll(async () => (await space.api.item(source)).task.status).toBe('done')
    }
    await space.send({
      kind: 'schedule.save',
      name: '周五展品清单',
      agentId: 'default',
      methodId: id,
      methodRevision: 1,
      text: '整理新增记录',
      revision: 0,
      enabled: true,
      timezone: 'UTC',
      cron: '30 15 * * 5',
    })
    await page.goto(space.host.url + '/#task=' + source)
    const card = page.getByLabel('方法改进')
    await button(card, '用新材料比较').click()
    await expect(card).toContainText('三楼 · 木印')
    await expect(button(card, '采用这处修改')).toHaveCount(0)
    await page.setViewportSize({ width: 390, height: 844 })
    await button(card, '换材料再试').click()
    await card.locator('textarea').fill('西楼绘画厅展出草图。')
    await button(card, '比较两版').click()
    await expect(card).toContainText('西楼 · 草图')
    await expect(card).toContainText('草图 · 西楼')
    await expect(card).toContainText('周五展品清单')
    await fits(page)
    await capture(page, 'new-material')
    await button(card, '采用这处修改').click()
    await expect(card).toContainText('已采用为第 2 版')
    await page.reload()
    await button(card, '恢复第 1 版').click()
    await button(card, '确认恢复为新版本').click()
    await expect
      .poll(async () => (await space.api.versions(id)).map((m) => m.revision))
      .toEqual([3, 2, 1])
    expect((await space.api.versions(id, 3))[0]?.instructions).toEqual(before + '。各条独立成行。')
    expect((await space.api.home()).schedules.find((s) => s.methodId === id)?.enabled).toBe(false)
  } finally {
    await model.close()
  }
})
