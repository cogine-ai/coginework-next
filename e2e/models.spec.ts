import { test, button, expect, capture, fits, submit } from './fixtures.ts'
import { envelope } from '../src/protocol/commands.ts'
import { readWorkbook, parseTable, summarize } from '../src/host/files/tables.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })

test('configure a model, see a real streamed prefix, revise in flight, then answer a question', async ({
  desk: p,
  space,
}) => {
  const release = Promise.withResolvers<void>()
  const service = await chatService(
    (req, i) => {
      if (i === 0) return { text: '我在整理材料', hold: release.promise, tail: '。' }
      if (i === 1) return { tool: 'ask_user', args: { question: '需要按月还是按周？' } }
      if (i === 3) return { text: '新一轮已开始' }
      return { text: JSON.stringify(req.messages).includes('按月') ? '已采用按月口径。' : '缺少信息' }
    },
    { apiKey: 'local-test-key' },
  )
  try {
    await button(p, '连接模型').click()
    await p.getByRole('button', { name: /添加模型/ }).click()
    await p.getByLabel('服务地址').fill(service.baseUrl)
    await p.getByLabel('API 密钥').fill('local-test-key')
    await p.getByLabel('服务简称').fill('本机测试')
    await button(p, '读取模型列表').click()
    await expect(p.getByLabel('模型 ID', { exact: true })).toHaveValue(service.model)
    await fits(p)
    await capture(p, 'model-settings')
    await p.getByLabel('支持图片输入').check()
    await button(p, '保存模型').click()
    await expect(p.getByLabel('新任务默认模型')).toContainText('本机测试')
    await button(p, '完成').click()
    await expect(p.getByLabel('选择模型', { exact: true })).toHaveValue(/test-chat/)
    await submit(p, '生成简报')
    await expect(p.getByText('我在整理材料', { exact: true })).toBeVisible()
    await p.getByLabel('发送方式').selectOption('patch')
    await p.getByLabel('添加文件', { exact: true }).setInputFiles('web/public/icon-180.png')
    await p.getByLabel('工作要求').fill('只分析华东')
    await button(p, '应用改口').click()
    await expect(p.getByText('只分析华东 · 已收到', { exact: true })).toBeVisible()
    release.resolve()
    await expect(p.getByLabel('回答问题')).toBeVisible()
    expect(JSON.stringify(service.calls[1]?.messages)).toContain('只分析华东')
    expect(JSON.stringify(service.calls[1]?.messages)).toContain('data:image/png;base64,')
    await expect(p.getByAltText('改口图片 icon-180.png')).toBeVisible()
    await fits(p)
    await capture(p, 'question')
    await p.getByLabel('回答问题').fill('按月')
    await button(p, '回复').click()
    await expect(p.getByText('已采用按月口径。', { exact: true })).toBeVisible()
    expect(service.calls).toHaveLength(3)
    const [task] = (await space.api.home()).tasks
    const detail = await space.api.item(task!.id)
    expect(detail.turns).toHaveLength(1)
    expect(detail.turns[0]?.correction?.state).toBe('applied')
    expect(JSON.stringify(detail)).not.toContain('local-test-key')
    await submit(p, '重新开始别的工作')
    await expect(p.getByText('新一轮已开始')).toBeVisible()
    expect(JSON.stringify(service.calls[3]?.messages)).not.toContain('只分析华东')
    expect(JSON.stringify(service.calls[3]?.messages)).not.toContain('data:image/')
    expect(await space.api.materials(task!.id)).toHaveLength(0)
    const storage = await p.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    expect(storage).not.toContain('local-test-key')
  } finally {
    release.resolve()
    await service.close()
  }
})

test('stopping a stream holds edited follow-ups and the user can choose one to continue', async ({
  page: p,
  space,
}) => {
  const release = Promise.withResolvers<void>()
  const service = await chatService((_req, i) =>
    i === 0
      ? { text: '正在核对第一份资料', hold: release.promise, tail: '完毕' }
      : { text: '只执行选中的后续工作' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '先处理封面')
    await expect(button(p, '停止当前运行')).toBeVisible()
    await p.getByLabel('工作要求').fill('下一份做中文版')
    await button(p, '加入队列').click()
    await button(p, '编辑队列消息').click()
    await p.getByLabel('编辑队列消息').fill('下一份做英文版')
    await button(p, '保存修改').click()
    await expect(p.locator('.queue')).toContainText('下一份做英文版')
    await button(p, '停止当前运行').click()
    await expect(p.locator('.queue')).toContainText('已暂停')
    await expect(p.getByText('已停止当前运行')).toBeVisible()
    expect(service.calls).toHaveLength(1)
    await button(p, '立即发送').click()
    await expect(p.getByText('只执行选中的后续工作')).toBeVisible()
    const modelInput = JSON.stringify(service.calls[1]?.messages)
    expect(modelInput).toContain('下一份做英文版')
    expect(modelInput).not.toContain('下一份做中文版')
    expect(service.calls).toHaveLength(2)
  } finally {
    release.resolve()
    await service.close()
  }
})

test('a held queue edit survives completion, reload and a competing device, leaving the ordinary draft intact', async ({
  page: p,
  space,
}) => {
  const release = Promise.withResolvers<void>()
  const service = await chatService((_req, i) =>
    i === 0 ? { text: '手头的工作', hold: release.promise } : { text: '已处理修改后的附件' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '核对')
    await expect(p.getByText('手头的工作')).toBeVisible()
    await p.getByLabel('工作要求').fill('后续原文')
    await button(p, '加入队列').click()
    await p.getByLabel('工作要求').fill('独立草稿')
    await button(p, '编辑队列消息').click()
    const editor = p.getByRole('textbox', { name: '编辑队列消息' })
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue('后续原文')
    await editor.fill('修改后的内容')
    await expect(editor).toHaveValue('修改后的内容')
    await p
      .getByLabel('追加队列附件')
      .setInputFiles({ name: '本月.txt', mimeType: 'text/plain', buffer: Buffer.from('材料 892') })
    await expect(button(p, '移除 本月.txt')).toBeVisible()
    await expect(editor).toHaveValue('修改后的内容')
    const task = (await space.api.home()).tasks[0]!
    const queued = (await space.api.item(task.id)).turns.find((t) => t.status === 'queued')!
    await expect(
      space.send({ kind: 'queue.send', turnId: queued.id, taskId: task.id }),
    ).rejects.toThrow(/编辑/)
    release.resolve()
    await expect(p.locator('.queue')).toContainText('已暂停')
    await p.reload()
    await expect(editor).toHaveValue('修改后的内容')
    await expect(p.getByLabel('工作要求')).toHaveValue('独立草稿')
    await button(p, '保存修改').click()
    await expect(p.locator('.queue')).toContainText('修改后的内容')
    expect(service.calls.length).toBe(1)
    expect(await space.api.materials(task.id)).toHaveLength(0)
    await button(p, '立即发送').click()
    await expect(p.getByText('已处理修改后的附件')).toBeVisible()
    expect(JSON.stringify(service.calls[1]!.messages)).toContain('材料 892')
    expect(await space.api.materials(task.id)).toHaveLength(1)
    await expect(p.getByLabel('工作要求')).toHaveValue('独立草稿')
  } finally {
    release.resolve()
    await service.close()
  }
})

test('a user can explicitly delegate, see the progress evidence and accept a goal', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((_body, i) => {
    if (i === 1)
      return {
        tool: 'report_progress',
        args: { result: 'more', evidence: '原单已定位', next: '核实金额' },
      }
    if (i === 3) return { tool: 'report_progress', args: { result: 'ready', evidence: '六笔金额一致' } }
    return { text: ['准备好了', '', '我找到了原单', '', '已核对，可以验收'][i] ?? 'unexpected' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '是否可以开始工作')
    await expect(p.getByText('准备好了')).toBeVisible()
    await button(p, '任务操作').click()
    await p.getByRole('menuitem', { name: '任务目标' }).click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel('工作目标').fill('进行复核')
    await dialog.getByLabel('验收条件').fill('逐项核对六笔金额')
    await dialog.getByLabel(/立即开始/).check()
    await button(dialog, '设定并开始').click()
    await expect(p.locator('.goal-strip')).toContainText('待验收')
    await p.locator('.goal-strip').click()
    await expect(dialog).toContainText('六笔金额一致')
    await capture(p, 'goal')
    await dialog.getByLabel('验收依据').fill('手工确认了结果')
    await button(dialog, '确认达成').click()
    await expect(p.locator('.goal-strip')).toContainText('已验收')
    expect(provider.calls[0]?.tools?.some((t) => t.function.name === 'report_progress')).toBe(false)
    expect(provider.calls[1]?.tools?.some((t) => t.function.name === 'report_progress')).toBe(true)
    expect(provider.calls.length).toBe(5)
  } finally {
    await provider.close()
  }
})
test('an approved preference survives in new tasks, can be corrected and can be rolled back without changing an existing task', async ({
  page: p,
  space,
}) => {
  const a = '汇总金额保留三位小数',
    b = '汇总金额保留一位小数'
  const provider = await chatService((req, i) => {
    if (i === 0) return { tool: 'remember_preference', args: { preference: a } }
    if (i === 3) return { tool: 'remember_preference', args: { preference: b, replaces: a } }
    const system = JSON.stringify(
      req.messages.filter((m) => m.role === 'system' || m.role === 'developer'),
    )
    return {
      text: [1, 4].includes(i)
        ? '更新请求已处理'
        : system.includes(a)
          ? '当前格式是三位'
          : system.includes(b)
            ? '当前格式是一位'
            : '没有指定格式',
    }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '这次只做华北。以后请记住金额保留三位。')
    await expect(p.locator('.question')).toContainText(a)
    expect((await space.api.preferences('default')).length).toEqual(0)
    await button(p, '允许一次').click()
    await expect(p.locator('.answer')).toContainText('更新请求已处理')
    await button(p, '新建任务').click()
    await submit(p, '我的金额格式是什么？')
    await expect(p.locator('.answer')).toContainText('当前格式是三位')
    expect(JSON.stringify(provider.calls[2]!.messages)).not.toContain('华北')
    expect(provider.calls[2]!.tools?.map((t) => t.function.name)).not.toContain('remember_preference')
    await submit(p, '把保存的偏好改为保留一位')
    await expect(p.locator('.question')).toContainText('替换原偏好')
    await button(p, '允许一次').click()
    await expect(p.locator('.answer').last()).toContainText('更新请求已处理')
    await button(p, '我的助手').click()
    await button(p, '编辑 小知').click()
    const d = p.getByRole('dialog')
    await expect(d.getByLabel('长期偏好')).toHaveValue(b)
    await d.getByLabel('偏好历史').selectOption({ index: 1 })
    await expect(d.getByLabel('长期偏好')).toHaveValue(a)
    await capture(p, 'memory')
    expect((await space.api.home()).agents[0]!.memory).toEqual(b)
    await button(d, '保存').click()
    await expect(d).toHaveAccessibleName('我的助手')
    await button(d, '关闭').click()
    await button(p, '新建任务').click()
    await submit(p, '继续用哪个金额格式？')
    await expect(p.locator('.answer')).toContainText('当前格式是三位')
    expect(await space.api.preferences('default')).toHaveLength(3)
  } finally {
    await provider.close()
  }
})

test('an explicit delivery keeps its verified version pinned and a model promise alone is not enough', async ({
  page,
  space,
}) => {
  const service = await chatService((_req, i) => {
    if (i === 0) return { text: '已经准备好了。' }
    if (i === 1) return { tool: 'write_document', args: { name: '交接清单.md', body: '初版交接内容' } }
    if (i === 2) return { text: '原件已保存。' }
    return { text: '报表已经生成。' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await page.goto(space.host.url)
    async function target(label: string) {
      await button(page, '使用方法').click()
      await page.getByRole('menuitem', { name: /指定交付文件/ }).click()
      await page
        .getByRole('dialog')
        .getByRole('button', { name: new RegExp(label) })
        .click()
    }
    await target('可编辑文档')
    await page.reload()
    await expect(page.locator('.chip')).toContainText('可编辑文档')
    await submit(page, '请输出交接清单')
    await expect(page.locator('.verified-file')).toContainText('已核对原件')
    expect(service.calls).toHaveLength(3)
    await page.locator('.result-file').click()
    await button(page, '编辑').click()
    await page.getByLabel('编辑正文').fill('后来手工修改')
    await button(page, '保存').click()
    await expect(page.getByLabel('选择成果版本')).toHaveValue('2')
    await page.reload()
    await expect(page.locator('.result-file')).toContainText('最新第 2 版')
    await page.locator('.result-file').click()
    await expect(page.getByLabel('选择成果版本')).toHaveValue('1')
    await expect(page.locator('.doc-scroll')).toContainText('初版交接内容')
    await page.reload()
    await target('可复算工作簿')
    await submit(page, '需要一张报表')
    await expect(page.locator('.answer .error')).toContainText('未生成指定文件「可复算工作簿」')
    await expect(page.getByText('报表已经生成。', { exact: true })).not.toBeVisible()
    expect(service.calls).toHaveLength(5)
    await fits(page)
    await capture(page, 'delivery')
  } finally {
    await service.close()
  }
})
test('the next turn gets the revised workbook, older pinned note and precise source, without another model call', async ({
  page: p,
  space,
}) => {
  const service = await chatService((req) => ({
    text: JSON.stringify(req.messages).includes('最新总额 2300 元')
      ? '最新版为 2300 元。'
      : '沿用了旧版本。',
  }))
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await p.getByText('分析表格').click()
    await button(p, '发送').click()
    await p.locator('.result-file').click()
    await p.locator('.sheet').getByText('2350', { exact: true }).click()
    await button(p, '添加批注').click()
    await p.getByLabel('批注内容').fill('这里还少一笔退款')
    await button(p, '保存批注').click()
    await button(p, '修改 A102 退款 E6').click()
    await p.getByRole('dialog').getByLabel('退款', { exact: true }).fill('50')
    await button(p, '保存并复算').click()
    await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
    const { tasks, models } = await space.api.home()
    const report = (await space.api.item(tasks[0]!.id)).artifacts[0]!
    const latestId = report.editions[1]!.resource.id
    await button(p, '收起资料栏').click()
    const live = models.find((m) => m.id.includes('test-chat'))!.id
    await p.getByLabel('选择模型', { exact: true }).selectOption(live)
    await submit(p, '刚才我手动修订之后，合计是多少钱？')
    await expect(p.locator('.answer').last()).toContainText('最新版为 2300 元。')
    expect(service.calls).toHaveLength(1)
    const sent = JSON.stringify(service.calls[0]!.messages)
    expect(sent).toContain(latestId)
    expect(sent).toContain('第 1 版批注')
    expect(sent).toContain('第 9 行')
    expect(sent).toContain('第 6 行原金额 850，退款 50')
    expect(service.calls[0]?.tools?.map((t) => t.function.name)).toContain('read_material')
  } finally {
    await service.close()
  }
})

test('model usage includes cache, flags gaps and opens the exact original task on a narrow screen', async ({
  page: p,
  space,
}) => {
  const service = await chatService(
    (_req, i) => ({ text: i === 0 ? '已核对库存。' : '已交付大纲。' }),
    {
      usage: (i) =>
        i === 0
          ? {
              prompt_tokens: 9300,
              completion_tokens: 1200,
              total_tokens: 10500,
              completion_tokens_details: { reasoning_tokens: 300 },
              prompt_tokens_details: { cached_tokens: 5200, cache_write_tokens: 1100 },
            }
          : undefined,
    },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '核对本周库存')
    await expect(p.getByText('10,500 tokens', { exact: true })).toBeVisible()
    const original = (await space.api.home()).tasks[0]!.id
    await space.send({ kind: 'task.start', agentId: 'default', text: '起草大纲' })
    await expect.poll(async () => (await space.api.usage()).models[0]?.missing).toBe(1)
    await button(p, '设置').click()
    await p.getByRole('button', { name: /模型用量/ }).click()
    const dialog = p.getByRole('dialog')
    await expect(dialog.getByText('10,500', { exact: true }).first()).toBeVisible()
    await expect(dialog.getByText('缓存读取 5,200', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/实际用量可能更高/)).toBeVisible()
    await p.getByLabel('用量统计范围').selectOption('1')
    await expect(dialog.getByText(/含推理 300/)).toBeVisible()
    await fits(p)
    await capture(p, 'usage')
    await p.setViewportSize({ width: 375, height: 780 })
    await fits(p)
    await capture(p, 'usage-phone')
    await dialog.getByRole('button', { name: /核对本周库存/ }).click()
    await expect(p.getByText('已核对库存。')).toBeVisible()
    await expect.poll(() => p.url()).toContain(original)
  } finally {
    await service.close()
  }
})

test('a work goal pauses at the requested token checkpoint and can resume for one step', async ({
  page: p,
  space,
}) => {
  const service = await chatService((_body, i) => {
    if (i === 1)
      return {
        tool: 'report_progress',
        args: { result: 'more', evidence: '确认三行数据', next: '核算小计' },
      }
    if (i === 3) return { tool: 'report_progress', args: { result: 'ready', evidence: '小计 312' } }
    return { text: i === 0 ? '准备就绪' : i === 2 ? '确认三行数据。' : '小计 312。' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '核实一组订单')
    await expect(p.getByText('准备就绪')).toBeVisible()
    await button(p, '任务操作').click()
    await p.getByRole('menuitem', { name: '任务目标' }).click()
    const d = p.getByRole('dialog')
    await d.getByLabel('工作目标').fill('核算小计')
    await d.getByLabel('验收条件').fill('核对原件与总额')
    await d.getByLabel(/用量复核点/).fill('100')
    await d.getByLabel(/立即开始/).check()
    await button(d, '设定并开始').click()
    await expect(p.locator('.goal-strip')).toContainText('待复核')
    await p.locator('.goal-strip').click()
    await expect(d).toContainText('累计已报告 114 tokens')
    await expect(d).toContainText('达到用量复核点')
    expect(service.calls.length).toBe(3)
    await capture(p, 'goal-checkpoint')
    await button(d, '继续推进').click()
    await button(d, '继续一次').click()
    await expect(p.locator('.goal-strip')).toContainText('待验收')
    await p.locator('.goal-strip').click()
    await expect(d).toContainText('累计已报告 228 tokens')
    expect(service.calls.length).toBe(5)
  } finally {
    await service.close()
  }
})

test('late same-named spreadsheets are numbered in order, survive reload and unlock the right analysis tool', async ({
  page: p,
  space,
}) => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  const service = await chatService((req, i) => {
    if (i === 0) return { text: '正在检查交付范围', hold: first.promise, tail: '。' }
    if (i === 1) return { text: '已收到第一份', hold: second.promise, tail: '。' }
    if (i === 2) return { tool: 'read_material', args: { source: '2' } }
    if (i === 3) return { tool: 'summarize_table', args: { source: '2', region: '华东' } }
    return {
      text: JSON.stringify(req.messages).includes('2,350.00')
        ? '新版净额 2,350.00 元。'
        : '未读到新版的结果',
      hold: finished.promise,
    }
  })
  try {
    await space.api.changeModels({ ...connection(service.baseUrl), vision: false })
    await p.goto(space.host.url)
    await submit(p, '请核对并交付净额明细')
    await expect(p.getByText('正在检查交付范围', { exact: true })).toBeVisible()
    const revise = async (path: string, text: string) => {
      await p.getByLabel('发送方式').selectOption('patch')
      await p.getByLabel('添加文件', { exact: true }).setInputFiles(path)
      await expect(button(p, '移除 orders.csv')).toBeVisible()
      await p.getByLabel('工作要求').fill(text)
      await button(p, '应用改口').click()
      await expect(p.getByText(text + ' · 已收到', { exact: true })).toBeVisible()
    }
    await revise('examples/delivery/orders.csv', '只看华东，扣除退款')
    const oldDraft = p.getByText('正在检查交付范围', { exact: true })
    await expect(oldDraft).toBeHidden()
    await p.getByText('查看调整前的草稿').click()
    await expect(oldDraft).toBeVisible()
    first.resolve()
    await expect(p.getByText('已收到第一份', { exact: true })).toBeVisible()
    await revise('examples/materials/orders.csv', '以第二份订单为准')
    await expect(p.getByText('已收到第一份', { exact: true })).toBeHidden()
    await p.setViewportSize({ width: 375, height: 812 })
    await p.reload()
    await expect(p.locator('.human .sent-files')).toHaveCount(2)
    expect(await p.locator('.sent-number').allTextContents()).toEqual(['1', '2'])
    expect(new Set(await p.locator('.sent-files small').allTextContents()).size).toBe(2)
    await expect(p.getByText('查看调整前的草稿')).toBeVisible()
    await expect(p.getByText('已收到第一份', { exact: true })).toBeHidden()
    second.resolve()
    await expect(p.locator('.answer')).toContainText('新版净额 2,350.00 元。')
    await expect(p.locator('.result-file').first()).toContainText('4 笔 · 净额 2,350.00 元')
    await expect(button(p, '复制回答')).toBeHidden()
    await p.locator('.result-file').first().click()
    await expect(p.locator('.sheet tr').nth(8).locator('td').last()).toHaveText('2350')
    await button(p, '收起资料栏').click()
    finished.resolve()
    await expect(button(p, '复制回答')).toBeVisible()
    expect(service.calls).toHaveLength(5)
    expect(JSON.stringify(service.calls[1]?.messages)).not.toContain('第二份订单')
    const combined = JSON.stringify(service.calls[2]?.messages)
    expect(combined).toMatch(/只看华东，扣除退款.*附件 1.*以第二份订单为准.*附件 2/)
    expect(service.calls[2]?.tools?.map((t) => t.function.name)).toContain('read_material')
    expect(service.calls[3]?.tools?.map((t) => t.function.name)).toContain('summarize_table')
    await expect(p.locator('.correction').filter({ hasText: '已交给模型' })).toHaveCount(2)
    await expect(p.locator('.thread')).toContainText('华东净额汇总.xlsx')
    await fits(p)
    await capture(p, 'revisions-mobile')
    const home = await space.api.home()
    const view = await space.api.item(home.tasks[0]!.id)
    const turn = view.turns[0]!
    expect(view.turns).toHaveLength(1)
    const original = turn.previousCorrections![0]!.files![0]!,
      selected = turn.correction!.files![0]!
    const report = view.artifacts.find((a) => a.kind === 'workbook')!
    const file = view.resources.find((r) => r.id === selected)!
    expect(report.derivedFrom?.resource.id).toBe(selected)
    expect(await space.api.materials(turn.taskId)).toHaveLength(0)
    const net = async (id: string) =>
      summarize(parseTable('orders.csv', await space.api.download(id)), '华东').rows.reduce(
        (s, r) => s + r.net,
        0,
      )
    expect(await net(original)).toBe(102468)
    expect(await net(selected)).toBe(2350)
    const sheet = readWorkbook(await space.api.download(report.editions[0]!.resource.id))
    expect(sheet[1]![0]).toContain(file.hash.slice(0, 10))
    expect(sheet[8]![5]).toBe('2350')
    const copy = await space.api.dispatch(
      envelope(home, { kind: 'task.branch', taskId: turn.taskId, fromTurn: turn.id, mode: 'fork' }),
    )
    const branch = await space.api.item(copy.taskId!)
    expect(await space.api.materials(copy.taskId!)).toHaveLength(0)
    expect(branch.resources.map((r) => r.id).sort()).toEqual([original, selected].sort())
    expect(branch.artifacts.find((a) => a.kind === 'workbook')?.derivedFrom?.resource.id).toBe(selected)
    await button(p, '编辑并重新运行').click()
    const edit = p.getByRole('dialog', { name: '编辑并重新运行' })
    await expect(edit.getByLabel('新的工作要求')).toHaveValue(
      /核对并交付[\s\S]*只看华东[\s\S]*第二份订单/,
    )
    await expect(button(edit, '移除 orders.csv')).toHaveCount(2)
  } finally {
    first.resolve()
    second.resolve()
    finished.resolve()
    await service.close()
  }
})

test('an explicit retry keeps both missed revisions through a host restart without adding them to a new conversation', async ({
  space,
  page: p,
}) => {
  const gate = Promise.withResolvers<void>()
  const service = await chatService((_req, i) =>
    i === 0
      ? { text: '初稿准备中', hold: gate.promise, tail: '。' }
      : { text: i === 1 ? '重新核对完成' : '新工作开始' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '算本周收款')
    await expect(p.getByText('初稿准备中', { exact: true })).toBeVisible()
    for (const text of ['只统计厦门', '扣除未到账的款项']) {
      await p.getByLabel('发送方式').selectOption('patch')
      await p.getByLabel('工作要求').fill(text)
      await button(p, '应用改口').click()
      await expect(p.getByText(text + ' · 已收到', { exact: true })).toBeVisible()
    }
    await button(p, '停止当前运行').click()
    await expect(p.locator('.correction').filter({ hasText: '未赶上本轮' })).toHaveCount(2)
    gate.resolve()
    await space.restart()
    await p.reload()
    await button(p, '重试').click()
    await expect(p.getByText('重新核对完成', { exact: true })).toBeVisible()
    const next = JSON.stringify(service.calls[1]?.messages)
    expect(next).toMatch(/算本周收款.*只统计厦门.*扣除未到账的款项/)
    expect(next.split('只统计厦门')).toHaveLength(2)
    await expect(p.locator('.correction').filter({ hasText: '已交给模型' })).toHaveCount(2)
    await submit(p, '再做一件事')
    await expect(p.getByText('新工作开始', { exact: true })).toBeVisible()
    expect(JSON.stringify(service.calls[2]?.messages)).not.toMatch(/只统计厦门|扣除未到账的款项/)
    expect(service.calls.length).toBe(3)
  } finally {
    gate.resolve()
    await service.close()
  }
})

test('a mobile revision can replace a document with a verified workbook or release the requirement without changing the queue', async ({
  page,
  space,
}) => {
  const original = Promise.withResolvers<void>()
  const later = Promise.withResolvers<void>()
  const service = await chatService((_, i) => {
    if (i === 0) return { text: '准备输出文档', hold: original.promise }
    if (i === 1) return { tool: 'summarize_table', args: { source: '1', region: '华东' } }
    if (i === 2) return { text: '已按修订交付 2,350 元。' }
    if (i === 3) return { text: '准备下一份', hold: later.promise }
    return { text: '只保留这条文字答复。' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(space.host.url)
    const choose = async (label: string) => {
      await button(page, '使用方法').click()
      await page.getByRole('menuitem', { name: /指定交付文件/ }).click()
      await page
        .getByRole('dialog')
        .getByRole('button', { name: new RegExp(label) })
        .click()
    }
    await choose('Word 文档')
    await page.getByLabel('添加文件', { exact: true }).setInputFiles('examples/materials/orders.csv')
    await expect(button(page, '移除 orders.csv')).toBeVisible()
    await submit(page, '汇总华东订单')
    await expect(page.getByText('准备输出文档', { exact: true })).toBeVisible()
    const mode = page.getByLabel('发送方式')
    await mode.selectOption('patch')
    await expect(page.locator('.composer .chip')).toContainText('Word 文档')
    await choose('可复算工作簿')
    await expect(page.locator('.composer .chip')).toContainText('可复算工作簿')
    await button(page, '撤回交付变更').click()
    await expect(page.locator('.composer .chip')).toContainText('Word 文档')
    await choose('可复算工作簿')
    await capture(page, 'revise-delivery')
    await button(page, '应用改口').click()
    await expect(page.locator('.correction')).toContainText('可复算工作簿')
    await page.reload()
    await expect(page.locator('.correction')).toContainText('已收到')
    original.resolve()
    await expect(page.locator('.verified-file')).toContainText('已核对原件')
    const summary = JSON.stringify(service.calls[1]?.messages)
    expect(summary).toMatch(/改为可复算工作簿.*summarize_table/)
    const id = (await space.api.home()).tasks[0]!.id
    let work = await space.api.item(id)
    expect(work.turns).toHaveLength(1)
    expect(work.turns[0]?.required).toBe('workbook')
    expect(work.turns[0]?.verified?.name).toMatch(/\.xlsx$/)
    await choose('可复算工作簿')
    await submit(page, '另一份')
    await expect(page.getByText('准备下一份', { exact: true })).toBeVisible()
    await mode.selectOption('patch')
    await button(page, '取消指定交付').click()
    await expect(page.locator('.composer .chip')).toContainText('取消本轮文件要求')
    await mode.selectOption('queue')
    await expect(page.locator('.composer .chip')).toHaveCount(0)
    await mode.selectOption('patch')
    await button(page, '取消指定交付').click()
    await button(page, '恢复原交付要求').click()
    await expect(button(page, '应用改口')).toBeDisabled()
    await button(page, '取消指定交付').click()
    await button(page, '应用改口').click()
    await expect(page.locator('.correction').last()).toContainText('取消指定交付文件')
    later.resolve()
    await expect(page.locator('.answer').last()).toContainText('只保留这条文字答复')
    await expect.poll(async () => (await space.api.item(id)).task.status).toBe('done')
    work = await space.api.item(id)
    expect(work.turns).toHaveLength(2)
    expect(work.turns[1]?.required).toBeUndefined()
    expect(work.turns[1]?.correction?.required).toBeNull()
    expect(JSON.stringify(service.calls[4]!.messages)).toContain('用户已取消原先指定的文件要求')
    expect(service.calls).toHaveLength(5)
    await fits(page)
  } finally {
    original.resolve()
    later.resolve()
    await service.close()
  }
})

test('a false Excel claim after a failed write is folded and never publishes a note as a workbook', async ({
  page,
  space,
}) => {
  const service = await chatService((_, i) =>
    i === 0
      ? { tool: 'write_document', args: { name: '本周复核.xlsx', body: '这不是表格' } }
      : { text: '已生成 Excel 工作簿。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await page.goto(space.host.url)
    await submit(page, '制作订单汇总')
    await expect(page.locator('.answer .error')).toContainText('未生成指定文件「可复算工作簿」')
    await expect(page.getByText('已生成 Excel 工作簿。', { exact: true })).not.toBeVisible()
    await expect(page.locator('.result-file')).toHaveCount(0)
    await page.reload()
    await expect(page.getByText('查看未通过交付检查的回复')).toBeVisible()
    await capture(page, 'rejected-workbook')
    await page.getByText('查看未通过交付检查的回复').click()
    await expect(page.getByText('已生成 Excel 工作簿。', { exact: true })).toBeVisible()
    expect(service.calls).toHaveLength(3)
  } finally {
    await service.close()
  }
})
