import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { worksheets } from '../test/fixtures/worksheets.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('an imported workbook can be inspected by tab in both the client and a running model', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((req, i) => {
    const content = JSON.stringify(req.messages)
    if (i === 0) return { tool: 'read_material', args: { source: '1', sheet: 'Orders' } }
    return {
      text:
        content.includes('华北') && content.includes('六月 & 上海') ? '两张表已核对。' : '工作表不对。',
    }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: '调序.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from(worksheets()),
    })
    await p.locator('.chip .file-link').click()
    const picker = p.getByLabel('选择工作表')
    await expect(picker).toHaveValue('六月 & 上海')
    await expect(p.locator('.sheet')).toContainText('735')
    await expect(picker.locator('option')).toHaveCount(2)
    await picker.selectOption('Orders')
    await expect(p.locator('.sheet')).toContainText('华北')
    await picker.selectOption('六月 & 上海')
    await expect(p.locator('.sheet')).toContainText('735')
    await fits(p)
    await capture(p, 'worksheets')
    await button(p, '收起资料栏').click()
    await submit(p, '查看另一个工作表 Orders 的地区。')
    await expect(p.getByText('两张表已核对。', { exact: true })).toBeVisible()
    const context = JSON.stringify(provider.calls[0]!.messages)
    expect(context).toContain('735')
    expect(context).not.toContain('华北')
    expect(context).not.toContain('隐藏')
  } finally {
    await provider.close()
  }
})

test('build a custom report from a draft in a narrow inspector, keep a lost receipt and calculate from originals', async ({
  desk: p,
  space,
}) => {
  await p.setViewportSize({ width: 375, height: 812 })
  await p.getByLabel('工作要求').fill('这份草稿不能一起发送')
  await p.getByLabel('添加文件', { exact: true }).setInputFiles('examples/hours.csv')
  await p.locator('.chip .file-link').click()
  await button(p, '分组统计').click()
  const form = p.getByRole('dialog')
  await form.getByLabel('第一分组').selectOption('团队')
  await button(form, '添加条件').click()
  await form.getByLabel('筛选列 1').selectOption('状态')
  await form.getByLabel('筛选值 1').fill('已确认')
  await button(form, '添加指标').click()
  await form.getByLabel('指标列 1').selectOption('工时')
  await form.getByLabel('逐行计算 1').selectOption('multiply')
  await expect(button(form, '生成 Excel')).toBeDisabled()
  await form.getByLabel('另一列 1').selectOption('单价')
  await button(form, '添加指标').click()
  await form.getByLabel('指标列 2').selectOption('工时')
  await form.getByLabel('统计方式 2').selectOption('average')
  await fits(p)
  await capture(p, 'group-phone')
  await p.route(
    '**/api/command',
    async (r) => {
      const reply = await r.fetch()
      expect(reply.ok()).toBe(true)
      await r.abort('failed')
    },
    { times: 1 },
  )
  await button(form, '生成 Excel').click()
  await expect(p.locator('.result-file')).toBeVisible()
  const home = await space.api.home()
  expect(home.tasks).toHaveLength(1)
  const item = await space.api.item(home.tasks[0]!.id)
  expect(item.turns[0]!.text).not.toContain('草稿')
  expect(item.turns[0]!.verified?.name).toContain('分组统计')
  expect(item.turns[0]!.model).toBe('workbench')
  expect(item.artifacts).toHaveLength(1)
  await p.locator('.result-file').click()
  await expect(p.locator('.sheet')).toContainText('1500')
  await p.getByLabel('选择工作表').selectOption('Data')
  await expect(p.locator('.sheet')).toContainText('420')
  await fits(p)
  await capture(p, 'group-detail')
  const [download] = await Promise.all([p.waitForEvent('download'), p.getByLabel('下载原件').click()])
  if (process.env.CW_EVIDENCE) await download.saveAs(process.env.CW_EVIDENCE + '/web/hours.xlsx')
  await p.getByTitle('查看来源').click()
  await expect(p.locator('.sheet')).toContainText('废弃镜头')
  await button(p, '收起资料栏').click()
  await p.setViewportSize({ width: 1440, height: 900 })
  await p.locator('.result-file').click()
  await expect(p.locator('.sheet')).toContainText('1500')
  await capture(p, 'group')
  await button(p, '新建任务').click()
  await expect(p.getByLabel('工作要求')).toHaveValue('这份草稿不能一起发送')
})

test('Pi receives the computed totals, then references the same verified native workbook', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((req, i) => {
    if (!i)
      return {
        tool: 'analyze_table',
        args: {
          source: '1',
          groupBy: ['团队'],
          filters: [{ column: '状态', op: 'eq', value: '已确认' }],
          metrics: [{ op: 'sum', column: '工时', multiply: '单价' }],
        },
      }
    return { text: JSON.stringify(req.messages).includes('1500') ? '合计 1500 元。' : '没有依据' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    const file = await space.api.upload(
      '工时.csv',
      new Uint8Array((await import('node:fs')).readFileSync('examples/hours.csv')),
    )
    const receipt = await space.send({
      kind: 'task.start',
      agentId: 'default',
      text: '统计已确认工时费用，按团队汇总',
      files: [file.id],
      required: 'workbook',
    })
    await p.goto(space.host.url + '/#task=' + receipt.taskId)
    await expect(p.getByText('合计 1500 元。', { exact: true })).toBeVisible()
    const item = await space.api.item(receipt.taskId!)
    expect(item.turns[0]?.status).toBe('done')
    expect(item.turns[0]?.verified?.hash).toEqual(item.artifacts[0]?.editions[0]?.resource.hash)
    expect(item.artifacts[0]?.derivedFrom?.resource.id).toBe(file.id)
    expect(provider.calls).toHaveLength(2)
  } finally {
    await provider.close()
  }
})

test('save a computed edition, keep only the recurring filter and remap a renamed header for one run', async ({
  page: p,
  space,
}) => {
  const provider = await chatService(() => ({ text: '不应调用模型' }))
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    const input = await space.api.upload(
      '本期临时工时.csv',
      new Uint8Array((await import('node:fs')).readFileSync('examples/hours.csv')),
    )
    const opened = await space.send({
      kind: 'table.analyze',
      agentId: 'default',
      source: input.id,
      spec: {
        groupBy: ['团队'],
        metrics: [{ column: '工时', op: 'sum', multiply: '单价' }],
        filters: [
          { column: '团队', op: 'eq', value: '制作' },
          { column: '状态', op: 'eq', value: '已确认' },
        ],
      },
    })
    await p.goto(space.host.url + '/#task=' + opened.taskId)
    await expect(p.locator('.answer')).toContainText('1180')
    await button(p, '保存为方法').click()
    const form = p.getByRole('dialog')
    await form.getByLabel('方法名称').fill('核算团队费用')
    const status = form.getByRole('checkbox', { name: /状态 等于 已确认/ })
    await expect(status).not.toBeChecked()
    await status.check()
    await expect(form.getByRole('checkbox', { name: /团队 等于 制作/ })).not.toBeChecked()
    await expect(form.locator('.recipe-review p')).toContainText('工时 × 单价')
    await expect(form.locator('.recipe-review p')).not.toContainText('制作')
    await fits(p)
    await capture(p, 'save-recipe')
    await button(form, '保存').click()
    await expect(form).toHaveCount(0)
    const [method] = (await space.api.home()).methods
    expect(method?.recipe?.filters).toEqual([{ column: '状态', op: 'eq', value: '已确认' }])
    expect(JSON.stringify(method)).not.toMatch(/本期临时|1180|制作/)
    await button(p, '新建任务').click()
    await p.reload()
    await button(p, '使用方法').click()
    await p.getByRole('menuitem', { name: /核算团队费用/ }).click()
    await p.getByLabel('添加文件', { exact: true }).setInputFiles('examples/hours-next.csv')
    await expect(p.locator('.draft-recipe')).toContainText('状态 等于 已确认')
    await expect(p.locator('.draft-recipe')).not.toContainText('制作')
    await capture(p, 'reuse-recipe')
    await button(p, '发送').click()
    await expect(p.locator('.answer')).toContainText('1390')
    await expect(p.locator('.answer')).toContainText('3 / 5')
    await expect(p.getByText('核算团队费用 · 第 1 版', { exact: true })).toBeVisible()
    expect(provider.calls).toHaveLength(0)
    const next = (await space.api.home()).tasks.find((t) => t.id !== opened.taskId)!
    const [replay] = (await space.api.item(next.id)).turns
    expect(replay?.model).toBe('workbench')
    expect(replay?.verified?.name).toMatch(/hours-next/)
    await button(p, '新建任务').click()
    await p.setViewportSize({ width: 375, height: 812 })
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: '表头变了.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('团队,小时,时薪,状态\n制作,5,161,已确认\n策划,8,147,已取消'),
    })
    await p.locator('.chip .file-link').click()
    await button(p, '分组统计').click()
    await form.getByLabel('套用统计方法').selectOption(method!.id)
    const apply = button(form, '套用到本次统计')
    await expect(apply).toBeDisabled()
    await expect(button(form, '生成 Excel')).toBeDisabled()
    await form.getByLabel('原列「工时」对应').selectOption('小时')
    await expect(form.getByLabel('原列「单价」对应').locator('option')).toHaveCount(2)
    await form.getByLabel('原列「单价」对应').selectOption('时薪')
    await fits(p)
    await capture(p, 'map-recipe')
    await apply.click()
    await expect(form.getByLabel('筛选值 1')).toHaveValue('已确认')
    await expect(form.getByLabel('另一列 1')).toHaveValue('时薪')
    await button(form, '生成 Excel').click()
    await expect(p.locator('.answer')).toContainText('805')
    expect((await space.api.home()).methods[0]).toEqual(method)
    expect(provider.calls).toHaveLength(0)
  } finally {
    await provider.close()
  }
})

test('every matching workbook carries its own receipt after reload and a later hand edit', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((_req, i) => {
    if (i === 0) return { tool: 'summarize_table', args: { source: '1', region: '华东' } }
    if (i === 1)
      return {
        tool: 'analyze_table',
        args: {
          source: '1',
          groupBy: ['category'],
          filters: [{ column: 'region', op: 'eq', value: '华东' }],
          metrics: [{ op: 'sum', column: 'gross_yuan', subtract: 'refund_yuan' }],
        },
      }
    return { text: '明细和分类表已做好。' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    const file = await space.api.upload(
      'orders.csv',
      new Uint8Array((await import('node:fs')).readFileSync('examples/materials/orders.csv')),
    )
    const { taskId } = await space.send({
      kind: 'task.start',
      agentId: 'default',
      text: '只需华东订单，给我两份工作簿，明细和分类统计。',
      files: [file.id],
      required: 'workbook',
    })
    await p.goto(space.host.url + '/#task=' + taskId)
    const cards = p.locator('.answer .result-file')
    await expect(cards.locator('.verified-file')).toHaveCount(2)
    const item = await space.api.item(taskId!)
    const verified = item.turns[0]!.verified!
    expect(item.artifacts).toHaveLength(2)
    const receipts = [verified, ...(verified.additional ?? [])]
    expect(receipts).toHaveLength(2)
    for (const book of item.artifacts) {
      const original = book.editions[0]!.resource
      expect(book.derivedFrom?.resource.id).toEqual(file.id)
      expect(receipts.find((r) => r.resourceId === original.id)).toMatchObject({
        hash: original.hash,
        version: 1,
        name: book.name,
      })
      const badge = cards.filter({ hasText: book.name }).locator('.verified-file')
      await expect(badge).toContainText(original.hash.slice(0, 10))
      await expect(badge).toHaveAttribute('title', book.name + ' · ' + original.hash)
    }
    const detail = cards.filter({ hasText: '华东净额汇总' })
    await expect(detail).toContainText('原金额 2,950.00 · 退款 600.00')
    await detail.click()
    await button(p, '修改 A102 退款 E6').click()
    await p.getByRole('dialog').getByLabel('退款', { exact: true }).fill('50')
    await button(p, '保存并复算').click()
    await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
    await p.setViewportSize({ width: 375, height: 812 })
    await p.reload()
    await expect(cards.locator('.verified-file')).toHaveCount(2)
    await expect(detail).toContainText('第 1 版')
    await expect(detail).toContainText('最新第 2 版')
    await fits(p)
    await capture(p, 'two-receipts')
    await detail.click()
    await expect(p.getByLabel('选择成果版本')).toHaveValue('1')
    await expect(button(p, '修改 A102 退款 E6')).toHaveCount(0)
    await expect(p.locator('.sheet tr').nth(5).locator('td').nth(4)).toHaveText('0')
    await expect(p.locator('.sheet tr').nth(8).locator('td').last()).toHaveText('2350')
    expect(provider.calls).toHaveLength(3)
  } finally {
    await provider.close()
  }
})
