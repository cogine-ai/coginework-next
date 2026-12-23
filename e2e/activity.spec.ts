import { test, expect, button, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
import type { Page } from '@playwright/test'

async function select(p: Page, name: string) {
  await button(p, '选择助手').click()
  await p.getByRole('menuitem', { name, exact: true }).click()
}

test('history is paged per assistant. Late older pages can never replace a switched assistant', async ({
  page: p,
  space,
}) => {
  const second = (
    await space.send({
      kind: 'agent.save',
      name: '合同复核',
      revision: 0,
      memory: '',
      instructions: '整理合同',
      color: 'pine',
    })
  ).entityId!
  const name = (await space.api.home()).agents.find((a) => a.id === 'default')!.name
  const old = await space.send({
    kind: 'task.start',
    text: '/提醒 我的历史',
    agentId: 'default',
    title: '原来的工作',
  })
  for (let i = 0; i < 63; i++) {
    await space.send({
      kind: 'task.start',
      agentId: second,
      title: '归档整理 ' + i,
      text: '/提醒 核对',
    })
  }
  await expect.poll(async () => (await space.api.home()).activity?.total).toBe(0)
  const home = await space.api.home()
  expect(home.hasMore).toBe(true)
  expect(home.tasks.some((t) => t.id === old.taskId)).toBe(false)
  await p.goto(space.host.url)
  const titles = p.locator('.nav-task')
  await expect(titles).toHaveCount(1)
  await expect(titles).toContainText('原来的工作')
  await expect(button(p, '加载更多')).toHaveCount(0)
  await select(p, '合同复核')
  await expect(titles).toHaveCount(60)
  const release = Promise.withResolvers<void>()
  const seen = Promise.withResolvers<void>()
  await p.route('**/api/tasks?**', async (route) => {
    if (!route.request().url().includes('offset=60')) return route.continue()
    const response = await route.fetch()
    seen.resolve()
    await release.promise
    await route.fulfill({ response }).catch(() => undefined)
  })
  try {
    await button(p, '加载更多').click()
    await seen.promise
    await select(p, name)
    await expect(titles).toHaveCount(1)
    release.resolve()
    await expect(titles).toContainText('原来的工作')
    // Returning to the same assistant retains the requested depth and re-reads that page.
    await select(p, '合同复核')
    await expect(titles).toHaveCount(63)
    await expect(button(p, '加载更多')).toHaveCount(0)
    await expect(titles.filter({ hasText: '原来的工作' })).toHaveCount(0)
    await fits(p)
  } finally {
    release.resolve()
  }
})

test.describe('across assistants', () => {
  test.use({ configurable: true })
  test('a phone can open the exact pending question, answer it and return to a different draft', async ({
    page: p,
    space,
  }) => {
    const service = await chatService((_body, i) =>
      i === 0
        ? { tool: 'ask_user', args: { question: '应按签约日还是到账日统计？' } }
        : { text: '已按到账日核对。' },
    )
    try {
      await space.api.changeModels(connection(service.baseUrl))
      const second = (
        await space.send({
          kind: 'agent.save',
          name: '合同复核',
          revision: 0,
          memory: '',
          instructions: '整理合同',
          color: 'pine',
        })
      ).entityId!
      await p.setViewportSize({ width: 390, height: 820 })
      await p.goto(space.host.url)
      await p.getByLabel('工作要求').fill('稍后继续的草稿')
      const waiting = await space.send({
        kind: 'task.start',
        agentId: second,
        title: '华东季度回款',
        text: '确认本次的统计范围',
      })
      const activity = button(p, '进行中的工作')
      await expect(activity).toContainText('1')
      await activity.click()
      const pane = p.getByRole('dialog', { name: '进行中的工作' })
      await expect(pane).toContainText('1 项待处理')
      await expect(pane).toContainText('合同复核')
      await expect(pane).toContainText('应按签约日还是到账日统计？')
      await fits(p)
      await capture(p, 'activity-mobile')
      await pane.getByRole('button', { name: /华东季度回款/ }).click()
      await expect(p).toHaveURL(new RegExp('#task=' + waiting.taskId + '$'))
      await p.getByLabel('回答问题').fill('按到账日')
      await button(p, '回复').click()
      await expect(p.locator('.answer')).toContainText('已按到账日核对。')
      await expect(activity).toHaveCount(0)
      await button(p, '新建任务').click()
      const agent = (await space.api.home()).agents.find((a) => a.id === 'default')!.name
      await select(p, agent)
      await expect(p.getByLabel('工作要求')).toHaveValue('稍后继续的草稿')
      expect(service.calls.length).toBe(2)
      await fits(p)
    } finally {
      await service.close()
    }
  })
})
