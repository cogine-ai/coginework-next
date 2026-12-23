import { test, expect, button, submit, capture, fits } from './fixtures.ts'

test('a saved method uses next month’s headers and data without leaking yesterday’s region', async ({
  desk: p,
  space,
}) => {
  await p.getByText('分析表格').click()
  await button(p, '发送').click()
  await expect(p.locator('.answer')).toContainText('2,350.00')
  await button(p, '保存为方法').click()
  const dialog = p.getByRole('dialog')
  await expect(dialog.getByLabel('方法名称')).toHaveValue('订单净额汇总')
  await expect(dialog.getByLabel('操作和检查方法')).not.toHaveValue(/华东|订单明细|2350/)
  await button(dialog, '保存').click()
  await expect(dialog).toHaveCount(0)
  await button(p, '新建任务').click()
  await expect(p.locator('.thread')).toHaveCount(0)
  await button(p, '使用方法').click()
  await p.getByRole('menuitem', { name: /订单净额汇总/ }).click()
  await p.locator('input[type=file]').setInputFiles('examples/next_month.csv')
  await expect(p.locator('.file-link')).toContainText('next_month.csv')
  await submit(p, '华北')
  await expect(p.locator('.answer')).toContainText('3,250.00')
  await expect(p.locator('.method-badge')).toContainText('第 1 版')
  await expect(p.locator('.answer')).not.toContainText('华东')
  await expect(p.locator('.answer')).toContainText('next_month.csv')
  expect((await space.api.home()).tasks).toHaveLength(2)
  await capture(p, 'method')
  await fits(p)
})

test('lost receipt is checked without resubmission and protects text composed afterwards', async ({
  desk: p,
  space,
}) => {
  let release!: () => void
  const received = new Promise<void>((resolve) => {
    release = resolve
  })
  let allow!: () => void
  const unblock = new Promise<void>((resolve) => {
    allow = resolve
  })
  await p.route(
    '**/api/command',
    async (route) => {
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      release()
      await unblock
      await route.abort('failed')
    },
    { times: 1 },
  )
  await p.getByLabel('工作要求').fill('/提醒 已收到')
  await button(p, '发送').click()
  await received
  await p.getByLabel('工作要求').fill('另一条未发的消息')
  allow()
  await expect(p.locator('.outgoing')).toHaveCount(0)
  await expect(p.getByRole('status')).toContainText('新输入已保留')
  await expect(p.getByLabel('工作要求')).toHaveValue('另一条未发的消息')
  expect((await space.api.home()).tasks).toHaveLength(1)
  await p.reload()
  await expect(p.getByLabel('工作要求')).toHaveValue('另一条未发的消息')
})

test('assistant, schedule, review evidence, aside and archived history are connected', async ({
  desk: p,
  space,
}) => {
  const dialog = p.getByRole('dialog')
  await button(p, '我的助手').click()
  await button(dialog, '新建助手').click()
  await dialog.getByLabel('名称').fill('财务同伴')
  await dialog.getByLabel('长期偏好').fill('保留小数')
  await button(dialog, '保存').click()
  await expect(button(p, '选择助手')).toContainText('财务同伴')
  await button(p, '工作计划').click()
  await button(dialog, '新建计划').click()
  await dialog.getByLabel('计划名称').fill('周五复核')
  await dialog.getByLabel('每次执行的工作').fill('/提醒 检查未收款')
  await button(dialog, '周五 17:00').click()
  await dialog.getByLabel('自动执行').uncheck()
  await button(dialog, '保存计划').click()
  await expect(dialog).toContainText('已暂停')
  await button(dialog, '立即执行').click()
  await button(dialog, '查看上次结果').click()
  await expect(p.locator('.answer')).toContainText('检查未收款')
  await button(p, '任务操作').click()
  await p.getByRole('menuitem', { name: '任务目标' }).click()
  await dialog.getByLabel('工作目标').fill('确认已复核')
  await dialog.getByLabel('验收条件').fill('留存原始记录')
  await dialog.getByLabel('几次尝试后提示复核').fill('1')
  await button(dialog, '设定目标').click()
  await expect(p.locator('.goal-strip')).toContainText('进行中')
  await submit(p, '/笔记 检查记录\n已收款')
  await p.locator('.goal-strip').filter({ hasText: '待复核' }).click()
  await expect(dialog).toContainText('已达到本次尝试上限')
  await dialog.getByLabel('验收依据').fill('已确认检查记录')
  await button(dialog, '确认达成').click()
  await expect(p.locator('.goal-strip')).toContainText('已验收')
  await button(p, '发起侧聊').last().click()
  await p.locator('.parent-link').click()
  await button(p, '任务操作').click()
  await p.getByRole('menuitem', { name: '归档任务' }).click()
  await expect(p.locator('.read-only')).toContainText('已归档')
  expect((await space.api.list('', true)).tasks).toHaveLength(2)
  await button(p, '已归档').click()
  await dialog
    .locator('.directory-row')
    .filter({ hasText: /^周五复核/ })
    .getByRole('button', { name: '恢复任务' })
    .click()
  await expect(dialog).toContainText('还没有归档任务')
})

test('an edited first request makes a separate branch and leaves both the original file and draft where they were', async ({
  desk: p,
  space,
}) => {
  await submit(p, '/笔记 初稿\n旧版原文')
  await expect(p.locator('.result-file')).toContainText('初稿')
  const [original] = (await space.api.home()).tasks
  await p.getByLabel('工作要求').fill('原任务草稿')
  await button(p, '编辑并重新运行').click()
  await p.getByLabel('新的工作要求').fill('/笔记 改稿\n新版原文')
  await button(p, '在新分支运行').click()
  await expect(p.locator('.result-file')).toContainText('改稿')
  await expect(p.locator('.result-file')).toHaveCount(1)
  await expect(p.locator('.human')).toHaveCount(1)
  const parent = await space.api.item(original!.id)
  expect(parent.turns).toHaveLength(1)
  expect(parent.artifacts[0]!.name).toContain('初稿')
  await p.getByRole('button', { name: /编辑分支.*返回/ }).click()
  await expect(p.getByLabel('工作要求')).toHaveValue('原任务草稿')
})
