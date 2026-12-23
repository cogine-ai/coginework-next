import { test, expect, button, submit, capture, fits } from './fixtures.ts'

test('a new edition arriving on mobile cannot replace a local draft or duplicate a copy after the reply gets lost', async ({
  desk: p,
  space,
}) => {
  await submit(p, '/笔记 排班\n周日轮休')
  const open = () => p.locator('.result-file').first().click()
  await open()
  await button(p, '编辑').click()
  const text = p.getByLabel('编辑正文')
  const alternate = '# 排班\n周三轮休'
  await text.fill(alternate)
  const taskId = (await space.api.home()).tasks[0]!.id
  const original = (await space.api.item(taskId)).artifacts[0]!
  await space.send({
    kind: 'artifact.edit',
    taskId,
    artifactId: original.id,
    version: 1,
    text: '# 排班\n周二轮休',
  })
  await expect(p.locator('.edition-state')).toContainText('最新为第 2 版')
  await p.reload()
  await open()
  const resume = button(p, '继续编辑草稿')
  await expect(resume.or(text)).toBeVisible()
  if (await resume.isVisible()) await resume.click()
  await expect(text).toHaveValue(alternate)
  await expect(p.getByLabel('选择成果版本')).toHaveValue('1')
  await p.setViewportSize({ width: 370, height: 780 })
  await capture(p, 'edition-recovery')
  await fits(p)
  await button(p, '对照新版').click()
  await expect(p.locator('.diff .removed')).toContainText('周二轮休')
  await expect(p.locator('.diff .added')).toContainText('周三轮休')
  await capture(p, 'edition-compare')
  await fits(p)
  await button(p, '返回草稿').click()
  await expect(text).toHaveValue(alternate)
  const retry = button(p, '另存副本')
  await p.route(
    '**/api/command',
    async (route) => {
      const reply = await route.fetch()
      expect(reply.ok()).toBeTruthy()
      await route.abort('failed')
    },
    { times: 1 },
  )
  await p.route('**/api/command/receipt', (route) => route.abort('failed'), { times: 1 })
  await retry.click()
  await expect(p.locator('.document .error')).toBeVisible()
  await expect(text).toHaveValue(alternate)
  await p.reload()
  await open()
  await expect(resume.or(text)).toBeVisible()
  if (await resume.isVisible()) await resume.click()
  await expect(text).toHaveValue(alternate)
  await button(p, '核对保存').click()
  const panel = p.locator('.document')
  await expect(panel.locator('.doc-scroll')).toContainText('周三轮休')
  await expect(text).toHaveCount(0)
  await expect(p.getByTitle('查看来源')).toContainText('第 1 版')
  await fits(p)
  await capture(p, 'edition-copy')
  const item = await space.api.item(taskId)
  expect(item.artifacts).toHaveLength(2)
  const copy = item.artifacts.find((a) => a.id !== original.id)!
  expect(copy.derivedFrom?.artifactId).toBe(original.id)
  expect(copy.version).toBe(1)
  await p.getByTitle('查看来源').click()
  await expect(panel.locator('.doc-scroll')).toContainText('周日轮休')
  await p.getByLabel('选择成果版本').selectOption('2')
  await expect(panel.locator('.doc-scroll')).toContainText('周二轮休')
  await expect(resume).toHaveCount(0)
})

test('a poster and an anchored note survive closing the panel without changing the saved art', async ({
  desk: p,
}) => {
  await p.getByText('设计海报').click()
  await button(p, '发送').click()
  const open = () => p.locator('.result-file').first().click()
  await open()
  await button(p, '夏夜音乐会').click()
  await p.getByLabel('图层文字').fill('周六晚风')
  await button(p, '收起资料栏').click()
  await open()
  await expect(p.getByLabel('海报画布')).toContainText('周六晚风')
  await button(p, '放弃修改').click()
  await expect(p.getByLabel('海报画布')).toContainText('夏夜音乐会')
  await button(p, '添加批注').click()
  await p.getByLabel('批注位置').fill('标题')
  await p.getByLabel('批注内容').fill('请核对日期')
  await p.reload()
  await open()
  await expect(p.getByLabel('批注位置')).toHaveValue('标题')
  await expect(p.getByLabel('批注内容')).toHaveValue('请核对日期')
  await button(p, '保存批注').click()
  await expect(p.locator('.doc-scroll .note')).toContainText('请核对日期')
  await p.reload()
  await open()
  await expect(p.locator('.doc-scroll .note')).toHaveCount(1)
  await expect(p.getByLabel('批注内容')).toHaveCount(0)
})

for (const accepted of [true, false])
  test(
    'a lost save reply is reconciled before another edit. Host accepted = ' + accepted,
    async ({ desk: p, space }) => {
      await submit(p, '/笔记 案例\n原文')
      await p.locator('.result-file').click()
      const taskId = (await space.api.home()).tasks[0]!.id
      const read = () => space.api.item(taskId)
      await button(p, '编辑').click()
      const text = p.getByLabel('编辑正文')
      await text.fill('目录已复核')
      let original: import('../src/protocol/commands.ts').Command | undefined
      await p.route(
        '**/api/command',
        async (route) => {
          original = route.request().postDataJSON()
          if (accepted) expect((await route.fetch()).ok()).toBeTruthy()
          await route.abort('failed')
        },
        { times: 1 },
      )
      await p.route('**/api/command/receipt', (route) => route.abort('failed'), { times: 1 })
      await button(p, '保存').click()
      await expect(button(p, '核对保存')).toBeVisible()
      await expect(text).not.toBeEditable()
      await expect(button(p, '另存副本')).toHaveCount(0)
      await p.reload()
      await p.locator('.result-file').first().click()
      const resume = button(p, '继续编辑草稿')
      await expect(resume.or(text)).toBeVisible()
      if (await resume.isVisible()) await resume.click()
      await expect(text).toHaveValue('目录已复核')
      await button(p, '核对保存').click()
      if (!accepted) {
        await expect(text).toBeEditable()
        await expect(p.locator('.document .error')).toContainText('主机未收到')
        expect((await read()).artifacts[0]!.version).toBe(1)
        expect(
          await space.api.dispatch(original!).then(
            () => true,
            () => false,
          ),
        ).toBe(false)
        await text.fill('目录已复核，请传阅')
        await button(p, '保存').click()
      }
      await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
      await expect(p.locator('.doc-scroll')).toContainText(
        accepted ? '目录已复核' : '目录已复核，请传阅',
      )
      const item = await read()
      expect(item.artifacts).toHaveLength(1)
      expect(item.artifacts[0]?.version).toBe(2)
    },
  )
