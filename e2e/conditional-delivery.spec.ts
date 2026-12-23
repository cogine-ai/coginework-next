import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('no download before a matched record, one after the requested supplement', async ({
  page,
  space,
}) => {
  const read = (source: string) => ({ tool: 'read_material', args: { source } })
  const dir = join(space.materials, 'checks')
  mkdirSync(dir)
  writeFileSync(join(dir, 'materials.txt'), '型号 AE6 单号 R-71 南门\n')
  writeFileSync(join(dir, 'stamp.txt'), '型号 AE6 单号 R-70 结论 可用\n型号 AE8 单号 R-71 结论 可用\n')
  const service = await chatService(
    (_, i) =>
      [
        read('materials.txt'),
        read('stamp.txt'),
        { text: '缺 AE6 与 R-71 同一条记录。' },
        read('added.txt'),
        { tool: 'check_delivery', args: { keys: ['AE6', 'R-71'], value: '可用', source: 'added.txt' } },
        { tool: 'write_document', args: { name: 'pass.txt', body: 'AE6 / R-71 / 南门' } },
        { text: '核对一致，凭条已保存。' },
      ][i] ?? { text: '稍后继续。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    const root = await space.api.addRoot(dir)
    const id = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [root.id],
        text: '核对 materials.txt 和 stamp.txt。只有同一型号和单号结论为“可用”，才能生成 pass.txt，写型号、单号、入口。若不符先别出件，只说缺什么。',
      })
    ).taskId!
    await page.goto(space.host.url + '/#task=' + id)
    await expect(page.locator('.answer').last()).toContainText('缺 AE6')
    await expect(page.locator('.result-file')).toHaveCount(0)
    await expect(page.getByText(/等待补齐交付依据/).first()).toBeVisible()
    expect((await space.api.item(id)).artifacts).toHaveLength(0)
    const reopened = await space.restart()
    expect((await reopened.item(id)).artifacts).toHaveLength(0)
    writeFileSync(join(dir, 'added.txt'), '型号 AE6 单号 R-71 结论 可用\n')
    await page.setViewportSize({ width: 360, height: 764 })
    await page.reload()
    await expect(page.getByText(/等待补齐交付依据/).first()).toBeVisible()
    await fits(page)
    await capture(page, 'before-evidence')
    await submit(page, '补的原件已放进目录，请继续。')
    await expect(page.locator('.answer').last()).toContainText('核对一致')
    await expect(page.locator('.result-file')).toHaveCount(1)
    const result = await reopened.item(id)
    expect(result.artifacts).toHaveLength(1)
    expect(result.artifacts[0]?.editions).toHaveLength(1)
    expect(
      new TextDecoder().decode(await reopened.download(result.artifacts[0]!.editions[0]!.resource.id)),
    ).toBe('AE6 / R-71 / 南门')
    expect(result.task.status).toBe('done')
    const evidence = page.locator('.delivery-evidence')
    await expect(evidence.locator('summary')).toContainText('交付依据 · AE6 / R-71')
    await evidence.locator('summary').click()
    await expect(evidence.getByRole('button')).toHaveCount(2)
    await expect(evidence).toContainText('可用')
    await expect(evidence).toContainText('materials.txt')
    await expect(evidence).not.toContainText('stamp.txt')
    await fits(page)
    await expect(evidence.getByRole('button').last()).toBeInViewport({ ratio: 1 })
    await capture(page, 'after-evidence')
    writeFileSync(join(dir, 'added.txt'), '型号 AE6 单号 R-71 结论 撤销\n')
    await evidence.getByRole('button', { name: /added\.txt/ }).click()
    await expect(page.locator('.document-text')).toContainText('AE6 单号 R-71 结论 可用')
    await fits(page)
  } finally {
    await service.close()
  }
})

test('a requested sample is marked in chat and remains separate from downloads after reload', async ({
  page,
  space,
}) => {
  const service = await chatService(() => ({ text: '展柜样式 · 编号待填，缺签收凭证。' }))
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await page.goto(space.host.url)
    await submit(page, '只有签收完成才能生成 view.md。没收到时请先给我看看文字样稿。')
    await expect(page.locator('.answer').last()).toContainText('样稿 · 仅供核对')
    await page.reload()
    await expect(page.locator('.answer').last()).toContainText('展柜样式')
    await expect(page.locator('.result-file')).toHaveCount(0)
    await fits(page)
  } finally {
    await service.close()
  }
})

test('the receipt opens the exact manually corrected version after another edit and reload', async ({
  page,
  space,
}) => {
  let id = ''
  const service = await chatService(
    (_, i) =>
      [
        { tool: 'write_document', args: { name: 'note.txt', body: '17 号口' } },
        { text: '第一版已存。' },
        { tool: 'read_material', args: { source: 'note.txt' } },
        {
          tool: 'use_document',
          args: {
            artifactId: id,
            version: 2,
            quote: '31 号口',
            reason: '入口已改成 31 号口，核对后沿用。',
          },
        },
        { text: '已核对。' },
      ][i] ?? { text: '无其他操作。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    const taskId = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        text: '写一份 note.txt，内容是 17 号口。',
      })
    ).taskId!
    await page.goto(space.host.url + '/#task=' + taskId)
    await expect(page.locator('.answer').last()).toContainText('第一版已存')
    id = (await space.api.item(taskId)).artifacts[0]!.id
    const edit = (version: number, text: string) =>
      space.send({ kind: 'artifact.edit', artifactId: id, taskId, version, text })
    await edit(1, '31 号口')
    await submit(page, '我手动改好了 note.txt。请核对 31 号口，沿用当前版。')
    const receipt = page.getByRole('button', { name: /沿用「note.txt」第 2 版/ })
    await expect(receipt).toBeVisible()
    await capture(page, 'adopted-receipt')
    await edit(2, '42 号口')
    await page.setViewportSize({ width: 360, height: 764 })
    await page.reload()
    await expect(receipt).toBeVisible()
    await fits(page)
    await receipt.click()
    await expect(page.locator('.doc-scroll')).toContainText('31 号口')
    await expect(page.locator('.doc-scroll')).not.toContainText('42 号口')
    await fits(page)
  } finally {
    await service.close()
  }
})
