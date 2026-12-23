import { test, expect, button, fits, capture } from './fixtures.ts'
import { resolve } from 'node:path'
test('selecting a schedule source does not submit or retarget the open task, and the schedule can run once', async ({
  desk: p,
  space,
}) => {
  await button(p, '工作计划').click()
  const dialog = p.getByRole('dialog', { name: '新建计划' })
  await button(p, '新建计划').click()
  await dialog.getByLabel('计划名称').fill('收款明细')
  await dialog.getByLabel('每次执行的工作').fill('/表格 华东')
  await button(dialog, '指定每次读取的文件').click()
  await p.getByLabel('本机绝对路径').fill(resolve('examples', 'materials'))
  await button(p, '添加').click()
  await p.getByRole('dialog', { name: '从目录添加文件' }).getByText('orders.csv').click()
  await expect(dialog).toContainText('orders.csv')
  await expect(dialog.getByLabel('仅文件内容变化时执行')).toBeChecked()
  expect((await space.api.home()).schedules).toHaveLength(0)
  await button(dialog, '保存计划').click()
  const list = p.getByRole('dialog', { name: '工作计划' })
  await expect(list).toContainText('有变化才执行')
  await list.getByText('收款明细', { exact: false }).first().click()
  const edit = p.getByRole('dialog', { name: '编辑计划' })
  await button(edit, '仅一次').click()
  await expect(edit.getByLabel('执行时间（本地）')).not.toHaveValue('')
  await fits(p)
  await capture(p, 'schedule')
  await button(edit, '保存计划').click()
  await expect(list).toBeVisible()
  const [plan] = (await space.api.home()).schedules
  expect(plan?.runAt).toBeGreaterThan(Date.now())
  expect(plan?.cron).toBeUndefined()
  expect(plan?.source?.whenChanged).toEqual(false)
  await button(list, '立即执行').click()
  await expect(list).toContainText('已执行')
  await button(list, '查看上次结果').click()
  await expect(p.locator('.answer')).toContainText('2,350.00')
  expect((await space.api.home()).schedules[0]!.enabled).toEqual(false)
})

test('an edit from a second client keeps a draft and its reviewed schedule on their chosen revision', async ({
  desk: p,
  space,
}) => {
  const method = {
    kind: 'method.save',
    name: '读周报',
    description: '',
    instructions: '保留原文',
    shortcut: '提醒',
    agentId: 'default',
    revision: 0,
    enabled: true,
  } as const
  const methodId = (await space.send(method)).entityId!
  await p.reload()
  await button(p, '使用方法').click()
  await p.getByRole('menuitem', { name: /读周报/ }).click()
  await p.getByLabel('工作要求').fill('复核周报')
  await button(p, '工作计划').click()
  const list = p.getByRole('dialog', { name: '工作计划' })
  await button(list, '新建计划').click()
  const dialog = p.getByRole('dialog', { name: '新建计划' })
  await dialog.getByLabel('计划名称').fill('周一汇总')
  await dialog.getByLabel('每次执行的工作').fill('上午整理周报')
  await dialog.getByLabel('套用方法').selectOption(methodId)
  await expect(dialog.getByLabel('方法更新后暂停计划，等我确认')).toBeChecked()
  await button(dialog, '保存计划').click()
  await expect(list).toContainText('周一汇总')
  await button(list, '关闭').click()
  await space.send({ ...method, methodId, revision: 1, instructions: '先核对原文，再提取未完成事项' })
  await expect(p.getByText('已选方法有新版本，请重新选择后发送。')).toBeVisible()
  await expect(button(p, '发送')).toBeDisabled()
  await expect(p.getByLabel('工作要求')).toHaveValue('复核周报')
  await p.reload()
  await expect(button(p, '发送')).toBeDisabled()
  await button(p, '工作计划').click()
  await expect(list).toContainText('方法变更，待确认')
  await list.getByText('周一汇总', { exact: false }).first().click()
  const edit = p.getByRole('dialog', { name: '编辑计划' })
  await expect(edit.getByLabel('自动执行')).not.toBeChecked()
  await edit.getByText('查看第 1 版到第 2 版的改动').click()
  const diff = edit.getByLabel('方法内容差异')
  await expect(diff.locator('.removed')).toContainText('保留原文')
  await expect(diff.locator('.added')).toContainText('提取未完成事项')
  await capture(p, 'method-updated')
  await button(edit, '改用第 2 版').click()
  await edit.getByLabel('自动执行').check()
  await button(edit, '保存计划').click()
  await expect(list).toBeVisible()
  await button(list, '关闭').click()
  const saved = (await space.api.home()).schedules[0]!
  expect(saved.methodRevision).toBe(2)
  expect(saved.enabled).toEqual(true)
  await button(p, '使用方法').click()
  await p.getByRole('menuitem', { name: /读周报/ }).click()
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('复核周报')
  await expect(p.locator('.method-badge')).toContainText('第 2 版')
})
