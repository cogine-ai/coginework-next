import { join, resolve } from 'node:path'
import { test, expect, button, capture, fits, submit } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })

test('trial uses fresh materials on a pinned method without touching prior tasks', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((req) => ({
    text: JSON.stringify(req.messages).includes('FT-06') ? '试用结果 · FT-06' : '没有试用编号',
  }))
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    const saved = await space.send({
      kind: 'method.save',
      agentId: 'default',
      revision: 0,
      name: '盘点登记',
      description: '标注陈列编号',
      enabled: true,
      instructions: '每份标注版次 FT-06 和材料中的陈列编号。',
    })
    await p.goto(space.host.url)
    await button(p, '方法库').click()
    const d = p.getByRole('dialog')
    await button(d, '试用').click()
    await p.setViewportSize({ width: 375, height: 780 })
    await d.getByLabel('新材料或要求').fill('请替新材料标注。')
    await d.getByLabel('期望结果').fill('两行文字')
    await d.getByLabel('选择新材料').setInputFiles({
      name: 'display.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('陈列编号 TX-204'),
    })
    await fits(p)
    await capture(p, 'method-trial')
    await button(d, '在新任务中试用').click()
    await expect(p.locator('.answer').last()).toContainText('试用结果')
    const home = await space.api.home()
    expect(home.tasks).toHaveLength(1)
    const turn = (await space.api.item(home.tasks[0]!.id)).turns[0]!
    expect(turn.method).toMatchObject({ id: saved.entityId, revision: 1 })
    expect(turn.files).toHaveLength(1)
    expect(turn.text).toContain('两行文字')
    expect(home.methods[0]!.revision).toBe(1)
    await fits(p)
  } finally {
    await provider.close()
  }
})
test('new preparation and the deliberate answer remain separate across a narrow-screen reload', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((req, i) => {
    if (!i) return { tool: 'ask_user', args: { question: '选白班还是晚班？' } }
    const history = JSON.stringify(req.messages)
    if (i === 1) return { text: history.includes('查标签') ? '贴标要求是**左上角**。' : '未收到要求' }
    return {
      text:
        history.includes('选晚班') && history.includes('左上角')
          ? '晚班执行，标签贴左上角。'
          : '没有收到全部内容',
    }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.setViewportSize({ width: 375, height: 790 })
    await p.goto(space.host.url)
    await submit(p, '先问我选哪个班次再做决定。')
    await p.getByText('暂不答复，先做其他准备').click()
    await p.getByLabel('独立准备要求').fill('先查标签。')
    await button(p, '先准备').click()
    await expect(p.locator('.prepare-history strong')).toHaveText('左上角')
    await expect(p.locator('.prepare-history')).toContainText('贴标要求是左上角')
    await p.reload()
    await expect(p.locator('.prepare-history')).toContainText('已整理')
    await expect(p.getByLabel('回答问题')).toHaveValue('')
    await fits(p)
    await capture(p, 'pending-mobile')
    await p.getByLabel('回答问题').fill('选晚班')
    await button(p, '回复').click()
    await expect(p.locator('.answer').last()).toContainText('晚班执行，标签贴左上角')
    const q = (await space.api.item((await space.api.home()).tasks[0]!.id)).turns[0]!.requests[0]!
    expect(q.responses).toEqual([['选晚班']])
    expect(q.preparation?.history[0]?.user).toBe(true)
    expect(provider.calls).toHaveLength(3)
    await fits(p)
  } finally {
    await provider.close()
  }
})
test('configure a real stdio tool and the read-back fields without entering JSON', async ({
  page: p,
  space,
}) => {
  await p.goto(space.host.url)
  await button(p, '扩展').click()
  const d = p.getByRole('dialog')
  await d.getByRole('button', { name: /^添加 MCP 服务/ }).click()
  await d.getByLabel('传输方式').selectOption('stdio')
  await d.getByLabel('服务标识').fill('studio')
  await d.getByLabel('用途').fill('展品调拨')
  await d.getByLabel('可执行文件').fill(process.execPath)
  await d
    .getByLabel('启动参数')
    .fill(
      [resolve('test/fixtures/inventory.mjs'), join(space.root, 'records.json'), 'plain'].join('\n'),
    )
  await button(d, '运行并读取工具').click()
  await d.getByLabel('get', { exact: true }).check()
  await d.getByLabel('我确认此工具只读').check()
  await d.getByLabel('move', { exact: true }).check()
  await d.getByText('写入核对（可选）').click()
  await d.getByLabel('指定 move 的核对方式').check()
  await expect(d.getByLabel('对象参数')).toHaveValue('itemId')
  await expect(d.getByLabel('版本参数')).toHaveValue('expectedVersion')
  await expect(d.getByLabel('要变更的参数')).toHaveValue('zone')
  await d.getByLabel('查回的编号').fill('data.itemId')
  await d.getByLabel('查回的版本').fill('data.version')
  await d.getByLabel('写后应相等的字段').fill('data.zone')
  await d.getByLabel('回执字段').fill('applied')
  await p.setViewportSize({ width: 390, height: 820 })
  await d.getByLabel('查回的编号').scrollIntoViewIfNeeded()
  await fits(p)
  await capture(p, 'mapping-mobile')
  await button(d, '启用所选工具').click()
  await expect(button(d, '停用studio')).toBeVisible()
  await fits(p)
})
