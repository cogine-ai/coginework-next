import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('create, query, revise and restore an assistant in place, then start a separate task', async ({
  page: p,
  space,
}) => {
  let target = ''
  const name = '报销校对',
    before = '核对发票金额和日期，列出缺失项。',
    after = '核对发票并先列出重复编号。'
  const provider = await chatService((req, i) => {
    if (i === 0) return { tool: 'save_assistant', args: { name, instructions: before, revision: 0 } }
    if (i === 1) return { text: '助手已保存。' }
    if (i === 2) return { tool: 'find_assistants', args: { agentId: target } }
    if (i === 3)
      return {
        tool: 'save_assistant',
        args: { name: '发票复核', instructions: after, revision: 1, agentId: target },
      }
    if (i === 4) return { text: '工作说明已更新。' }
    const context = JSON.stringify(req.messages)
    return { text: context.includes(before) && !context.includes(after) ? '请提供发票' : '错误版本' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '创建一个核对发票的助手，叫报销校对')
    await expect(p.locator('.question')).toContainText('创建助手「报销校对」')
    expect((await space.api.home()).agents).toHaveLength(1)
    await button(p, '允许一次').click()
    const card = p.locator('.assistant-change')
    await expect(card).toContainText('已创建 · 报销校对')
    const { agents, tasks } = await space.api.home()
    target = agents.find((x) => x.name === name)!.id
    expect(tasks[0]?.agentId).toBe('default')
    await expect(p.locator('.answer')).toContainText('助手已保存')
    await submit(p, '把它改名为发票复核，工作说明改成先列出重复编号')
    const decision = p.locator('.question').last()
    await expect(decision).toContainText(before)
    await expect(decision).toContainText(after)
    await expect(decision).toContainText(target.slice(-8))
    expect(JSON.stringify(provider.calls[3]?.messages)).toContain(before)
    expect(await space.api.profiles(target)).toHaveLength(0)
    const style = await decision
      .locator('pre')
      .evaluate((el) => ({ inner: el.scrollHeight, visible: el.clientHeight }))
    expect(style.inner).toBeLessThanOrEqual(style.visible + 1)
    await capture(p, 'assistant-change')
    await button(p, '允许一次').click()
    await expect(card.last()).toContainText('已更新 · 发票复核')
    await expect(p.locator('.answer').last()).toContainText('工作说明已更新')
    await button(p, '我的助手').click()
    await button(p, '编辑 发票复核').click()
    const d = p.getByRole('dialog')
    await d.getByLabel('工作说明历史').selectOption({ index: 1 })
    await expect(d.getByLabel('名称', { exact: true })).toHaveValue(name)
    await expect(d.getByRole('textbox', { name: '工作说明', exact: true })).toHaveValue(before)
    expect((await space.api.home()).agents.find((x) => x.id === target)?.instructions).toBe(after)
    await button(d, '保存').click()
    await expect(d).toHaveAccessibleName('我的助手')
    await button(d, '关闭').click()
    await expect(card.first()).toContainText('用「报销校对」开始新任务')
    await card.first().click()
    await expect(p.locator('.thread')).toHaveCount(0)
    await submit(p, '可以开始了')
    await expect(p.locator('.answer')).toContainText('请提供发票')
    expect(provider.calls.at(-1)?.tools?.map((t) => t.function.name)).not.toContain('find_assistants')
    const current = await space.api.home()
    expect(current.tasks.find((x) => x.id === tasks[0]!.id)?.agentId).toBe('default')
    expect(current.tasks.filter((x) => x.agentId === target)).toHaveLength(1)
    expect(current.agents).toHaveLength(2)
    expect((await space.api.profiles(target)).map((h) => h.revision)).toEqual([3, 2])
    await fits(p)
  } finally {
    await provider.close()
  }
})
