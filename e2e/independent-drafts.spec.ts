import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, button, expect, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('two useful drafts remain distinct from a decision and its final output across a mobile reload', async ({
  page,
  space,
}) => {
  const write = (name: string, body: string) => ({ tool: 'write_document', args: { name, body } })
  const service = await chatService(
    (_, i) =>
      [
        {
          tool: 'ask_user',
          args: {
            question: '选哪种衬纸？',
            prepare: '准备独立的清单和提示',
            prepareFiles: [{ name: 'kit.md', from: ['棉线四卷'] }, 'notice.txt'],
          },
        },
        write('kit.md', '棉线四卷'),
        write('notice.txt', '请勿折叠。'),
        { text: '两份材料已经准备。' },
        write('card.txt', '宣纸'),
        { text: '采用宣纸。' },
      ][i] ?? { text: '已结束。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await page.goto(space.host.url)
    await submit(
      page,
      '先问我衬纸用什么。等我答复期间请分别生成 kit.md 和 notice.txt，写棉线四卷和请勿折叠。回答后再把选定衬纸写入 card.txt。',
    )
    const card = page.locator('.question')
    await expect(card).toContainText('kit.md · 已保存独立草稿')
    await expect(card).toContainText('notice.txt · 已保存独立草稿')
    await expect(page.locator('.result-file')).toHaveCount(2)
    const taskId = (await space.api.home()).tasks[0]!.id
    const before = await space.api.item(taskId)
    expect(before.task.status).toBe('waiting')
    expect(before.turns[0]?.verified).toBeUndefined()
    await expect(card).toContainText('两份材料已经准备')
    const reopened = await space.restart()
    expect((await reopened.item(taskId)).task.status).toBe('waiting')
    await page.setViewportSize({ width: 360, height: 764 })
    await page.reload()
    await expect(page.getByLabel('回答问题')).toBeVisible()
    await fits(page)
    await capture(page, 'waiting-drafts')
    await page.getByLabel('回答问题').fill('宣纸')
    await button(page, '回复').click()
    await expect(page.locator('.result-file')).toHaveCount(3)
    await expect(page.locator('.answer').last()).toContainText('采用宣纸')
    const done = await reopened.item(taskId)
    expect(done.artifacts.map((a) => a.name).sort()).toEqual(['card.txt', 'kit.md', 'notice.txt'])
    for (const doc of before.artifacts)
      expect(done.artifacts.find((a) => a.id === doc.id)?.version).toBe(1)
    await fits(page)
  } finally {
    await service.close()
  }
})

test('answering a question leaves only the gated output pending, with two identifiable drafts across restart', async ({
  page,
  space,
}) => {
  const dir = join(space.materials, 'brief')
  mkdirSync(dir)
  writeFileSync(join(dir, 'order.txt'), '档号 LB9 桶号 S12\n')
  const file = join(dir, 'result.txt')
  writeFileSync(file, '档号 LB9 桶号 S120 入库 同意\n')
  const read = (source: string) => ({ tool: 'read_material', args: { source } })
  const write = (name: string, body: string) => ({ tool: 'write_document', args: { name, body } })
  const actions = [
    { tool: 'ask_user', args: { question: '几点入库？', prepareFiles: ['zone.md', 'key.txt'] } },
    write('zone.md', '三区'),
    write('key.txt', '蓝钥匙'),
    { text: '两份独立草稿已保存。' },
    read('order.txt'),
    read('result.txt'),
    { text: '缺 S12 的入库记录。' },
    read('result.txt'),
    {
      tool: 'check_delivery',
      args: { keys: ['LB9', 'S12'], source: 'result.txt', field: '入库', value: '同意' },
    },
    write('stamp.txt', 'LB9 S12 16:20'),
    { text: '入库条已保存。' },
  ]
  const service = await chatService((_, i) => actions[i] ?? { text: '停在这里。' })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    const root = await space.api.addRoot(dir)
    const id = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [root.id],
        text: '先问我几点入库。等我回答时，先把三区写到 zone.md，把蓝钥匙写到 key.txt，都是独立草稿。检查 order.txt 和 result.txt。只有同一档号和桶号的入库为“同意”才生成 stamp.txt，写上编号和时间。',
      })
    ).taskId!
    await page.setViewportSize({ width: 365, height: 765 })
    await page.goto(space.host.url + '/#task=' + id)
    const drafts = page.locator('.result-file').filter({ hasText: '独立草稿' })
    await expect(page.locator('.question')).toContainText('已保存 2 / 2 份准备稿')
    await expect(drafts).toHaveCount(2)
    await page.getByLabel('回答问题').fill('16:20')
    await button(page, '回复').click()
    const remaining = page.getByLabel('未完成事项').last()
    await expect(remaining).toContainText('stamp.txt · 等待补齐交付依据')
    await expect(remaining).not.toContainText(/key\.txt|zone\.md/)
    await expect(page.locator('.result-file')).toHaveCount(2)
    await fits(page)
    await capture(page, 'waiting-record')
    await expect(drafts).toHaveCount(2)
    const api = await space.restart()
    writeFileSync(file, '档号 LB9 桶号 S12 入库 同意\n')
    await page.reload()
    await expect(remaining).toContainText('stamp.txt')
    await submit(page, '记录已更新，请继续。')
    await expect(page.locator('.delivery-evidence summary')).toContainText('LB9 / S12')
    await expect(page.locator('.result-file')).toHaveCount(3)
    await expect(drafts).toHaveCount(2)
    const task = await api.item(id)
    expect(task.task.outcome?.state).toBe('delivered')
    expect(task.artifacts.every((a) => a.editions.length === 1)).toBeTruthy()
    await fits(page)
  } finally {
    await service.close()
  }
})
