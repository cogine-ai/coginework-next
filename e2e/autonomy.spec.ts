import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })

test('two read-only checks return to a phone and the child opens as a source, not a second editor', async ({
  page: p,
  space,
}) => {
  const service = await chatService((req, i) => {
    if (!i)
      return {
        tool: 'delegate_research',
        args: {
          tasks: [
            { question: '查阅第一仓库', sources: ['1'] },
            { question: '查阅第二仓库', sources: ['2'] },
          ],
        },
      }
    if (req.tools?.some((t) => t.function.name === 'delegate_research'))
      return { text: '两边的结果都已收到。' }
    return { text: JSON.stringify(req.messages).includes('BX-62') ? '一号箱 BX-62' : '二号箱 HQ-34' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.setViewportSize({ width: 375, height: 812 })
    await p.goto(space.host.url)
    await p.getByLabel('添加文件', { exact: true }).setInputFiles(
      ['BX-62', 'HQ-34'].map((text, i) => ({
        name: '库房' + i + '.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from(text),
      })),
    )
    await submit(p, '委派两位助手按仓库分头查证标签')
    const team = p.getByLabel('并行查证', { exact: true })
    await expect(team).toContainText('2 / 2')
    await expect(p.getByText('两边的结果都已收到。')).toBeVisible()
    await team.locator('summary').first().click()
    await expect(team.getByText('一号箱 BX-62')).toBeVisible()
    await fits(p)
    await capture(p, 'team-phone')
    await team.getByRole('button', { name: /查阅第一仓库/ }).click()
    await expect(button(p, '返回主任务')).toBeVisible()
    await expect(p.getByLabel('工作要求')).toHaveCount(0)
    await button(p, '返回主任务').click()
    await expect(team).toHaveCount(1)
    await expect(p.getByLabel('工作要求')).toBeVisible()
    expect(service.calls.length).toBe(4)
  } finally {
    await service.close()
  }
})

test('a missing link on a phone is a pending item, and its continuation refers to the exact earlier turn', async ({
  page: p,
  space,
}) => {
  const service = await chatService((_, i) =>
    !i
      ? { tool: 'read_material', args: { source: '1' } }
      : { text: i === 1 ? '下一份记录未提供。' : '我会保留原来的交接要求。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto(space.host.url)
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: '栈桥.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('下一站为 ZR-8.txt。'),
    })
    await submit(p, '从栈桥.txt 追溯交接代码，按顺序列出经过的文件名。')
    const remaining = p.getByLabel('未完成事项')
    await expect(remaining).toContainText('ZR-8.txt')
    await p.reload()
    await expect(remaining).toContainText('栈桥.txt')
    await fits(p)
    await capture(p, 'unfinished-phone')
    await button(p, '继续未完成项').click()
    await expect(p.getByText('我会保留原来的交接要求。')).toBeVisible()
    const task = (await space.api.home()).tasks[0]!
    const { turns } = await space.api.item(task.id)
    expect(turns[0]!.outcome?.state).toBe('partial')
    expect(turns[1]!.continueFrom).toBe(turns[0]!.id)
    expect(JSON.stringify(service.calls[2]?.messages.at(-1))).toContain('ZR-8.txt')
  } finally {
    await service.close()
  }
})

test('undo the latest assistant interval without losing the signature added by the owner', async ({
  page: p,
  space,
}) => {
  let id = ''
  const service = await chatService((_, i) => {
    if (!i) return { tool: 'read_material', args: { source: id } }
    if (i === 1)
      return {
        tool: 'edit_document',
        args: { artifactId: id, version: 2, edits: [{ before: 'A-18', after: 'B-59' }] },
      }
    return { text: '场次已更正为 B-59。' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '/笔记 核验记录\n场次 A-18')
    await expect(p.locator('.result-file').first()).toBeVisible()
    const taskId = (await space.api.home()).tasks[0]!.id
    const latest = async () => (await space.api.item(taskId)).artifacts[0]!
    id = (await latest()).id
    const signed = '场次 A-18\n人工复核 周黎\n'
    await space.send({ kind: 'artifact.edit', taskId, artifactId: id, version: 1, text: signed })
    await submit(p, '请把核验记录中的场次改成 B-59，保留人工签名。')
    await p.locator('.turn-changes summary').click()
    await button(p, '撤销助手改动').click()
    await expect(p.locator('.turn-changes')).toContainText('第 2 版')
    await fits(p)
    await expect(button(p, '确认恢复')).toBeInViewport({ ratio: 1, timeout: 1500 })
    await expect(p.getByText('已保存「核验记录.md」第 1 版。', { exact: true })).toBeVisible()
    await capture(p, 'change-undo')
    await button(p, '确认恢复').click()
    await expect.poll(async () => (await latest()).version).toBe(4)
    const artifact = await latest()
    const read = async (index: number) =>
      Buffer.from(await space.api.download(artifact.editions[index]!.resource.id)).toString('utf8')
    expect(await read(2)).toBe(signed.replace('A-18', 'B-59'))
    expect(await read(3)).toBe(signed)
    await expect(button(p, '撤销助手改动')).toHaveCount(0)
  } finally {
    await service.close()
  }
})

test('a phone opens the inline original and marks its old gap as followed up after the missing file arrives', async ({
  page: p,
  space,
}) => {
  const service = await chatService((_, i) => ({
    text: i === 0 ? '还缺东江.txt。' : '出库.txt → 东江.txt，交接代码 AW-862。',
  }))
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto(space.host.url)
    const upload = async (name: string, text: string) => {
      await p
        .getByLabel('添加文件', { exact: true })
        .setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })
    }
    await upload('出库.txt', '下一站 东江.txt。')
    await submit(p, '从出库.txt 追溯到终点，按顺序列出全部文件名和交接代码。')
    const gap = p.getByLabel('未完成事项')
    await expect(gap).toContainText('东江.txt')
    await button(gap, '查看原件').click()
    await expect(p.getByText('下一站 东江.txt。', { exact: true })).toBeVisible()
    await p.reload()
    await upload('东江.txt', '交接代码 AW-862。')
    await submit(p, '继续，补上东江.txt。')
    await expect(p.locator('.answer').last()).toContainText('AW-862')
    await expect(gap).toContainText('已有后续')
    await expect(button(p, '继续未完成项')).toHaveCount(0)
    await fits(p)
    await capture(p, 'supplement-phone')
    const task = (await space.api.home()).tasks[0]!
    const { turns } = await space.api.item(task.id)
    expect(task.status).toBe('done')
    expect(turns.at(-1)!.steps).toHaveLength(0)
    expect(turns.at(-1)!.continueFrom).toBe(turns[0]!.id)
    expect(turns.at(-1)!.outcome?.remaining).toEqual([])
  } finally {
    await service.close()
  }
})
