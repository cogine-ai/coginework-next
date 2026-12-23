import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('review exact changes to an attached original, apply once, read back and undo', async ({
  page: p,
  space,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'cue-'))
  const name = '进场通告.md'
  const path = join(dir, name)
  const body = '# 雁山报告厅\n\n凭票入场 9:05\n讲座开始 9:30\n\n请将手机调为静音。\n'
  const draft = body.replace('9:05', '9:10')
  writeFileSync(path, body)
  const service = await chatService((_, i) =>
    i
      ? { text: '已拟好改稿，等待您核对。' }
      : { tool: 'write_document', args: { name, body: draft.trim() } },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await button(p, '工作目录').click()
    const d = p.getByRole('dialog')
    await p.getByLabel('本机绝对路径').fill(dir)
    await button(d, '添加').click()
    await d.getByRole('button', { name: /浏览 cue-/ }).click()
    await d.getByText(name).click()
    await button(p, '应用到原件 ' + name).click()
    await submit(p, '将凭票入场时间调整到 9:10，其他内容保留。')
    const panel = p.getByLabel('原件变更 ' + name)
    await expect(panel).toContainText('待应用')
    await expect(p.locator('.nav-row.current .nav-caption')).toContainText('原件待应用')
    await button(panel, '审阅改动').click()
    await expect(panel.getByLabel('差异正文')).toContainText('+凭票入场 9:10')
    expect(readFileSync(path, 'utf8')).toBe(body)
    await capture(p, 'original-review')
    await button(panel, '确认应用到原件').click()
    await expect(panel).toContainText('已应用并读回')
    await expect(p.locator('.nav-row.current .nav-caption')).toContainText('原件已应用')
    expect(readFileSync(path, 'utf8')).toBe(draft)
    await p.reload()
    await p.setViewportSize({ width: 390, height: 844 })
    await button(panel, '查看撤销差异').click()
    await fits(p)
    await capture(p, 'original-undo')
    await button(panel, '确认撤销写回').click()
    await expect(panel).toContainText('已撤销')
    expect(readFileSync(path, 'utf8')).toBe(body)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('browse beyond the first 300 rows, search the workspace and open the exact hit from activity', async ({
  page: p,
  space,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'folio-'))
  const name = '档案-326.md'
  const code = 'YU-241'
  for (let i = 1; i <= 326; i++)
    writeFileSync(
      join(dir, '档案-' + i + '.md'),
      i === 326 ? '分区清单\n' + code + ' 是临溪街道。' : '暂无。',
    )
  const service = await chatService((_, i) =>
    i === 0
      ? { tool: 'search_workspace', args: { root: '1', query: code } }
      : i === 1
        ? { tool: 'read_material', args: { source: name } }
        : { text: '临溪街道。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await button(p, '工作目录').click()
    const d = p.getByRole('dialog')
    await p.getByLabel('本机绝对路径').fill(dir)
    await button(d, '添加').click()
    await d.getByRole('button', { name: /浏览 folio-/ }).click()
    await expect(d.getByText(name)).toHaveCount(0)
    await d.getByRole('button', { name: /继续加载.*300.*326/ }).click()
    await expect(d.getByText(name)).toBeVisible()
    await button(d, '目录').click()
    const choice = d.locator('.directory-row button[aria-pressed]').first()
    if ((await choice.getAttribute('aria-pressed')) !== 'true') await choice.click()
    await button(d, '完成').click()
    await submit(p, '在各档案正文查找编号 YU-241，告诉我街道。')
    await expect(p.getByText('临溪街道。', { exact: true })).toBeVisible()
    await p.getByText('2 个操作', { exact: true }).click()
    await expect(p.getByText(/命中 1 份.*326/)).toBeVisible()
    await button(p, '定位命中 ' + name + ' 第 2 行').click()
    await expect(p.getByRole('complementary', { name: '资料和成果' }).locator('mark')).toHaveText(code)
    await fits(p)
    await capture(p, 'workspace-lookup')
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const conflict of [false, true])
  test(
    conflict
      ? 'a disputed group makes a partial undo explicit and never overwrites the contested line'
      : 'a spoken undo uses one linked review even after a reload and a human addition',
    async ({ page, space }) => {
      const dir = mkdtempSync(join(tmpdir(), 'doors-'))
      const paths = ['大门.txt', '展台.md']
      const src = '门厅 第一区\n出口 右行\n安静观展\n'
      const draft = src.replace('第一区', '第二十区')
      const note = '下一组 9:14\n'
      const disk = () => paths.map((path) => readFileSync(join(dir, path), 'utf8'))
      paths.forEach((path) => writeFileSync(join(dir, path), src))
      const provider = await chatService((_, i) => {
        const name = paths[Math.floor(i / 2)]!
        if (i < 4)
          return i % 2
            ? { tool: 'write_document', args: { name, body: draft.trim() } }
            : { tool: 'read_material', args: { source: name } }
        return { text: i === 4 ? '已拟好改稿。' : '已撤销好了。' }
      })
      try {
        await space.api.changeModels(connection(provider.baseUrl))
        const root = await space.api.addRoot(dir)
        const taskId = (
          await space.send({
            kind: 'task.start',
            agentId: 'default',
            roots: [root.id],
            text: '请直接修改大门.txt 和展台.md 两份原件，把第一区改为第二十区。',
          })
        ).taskId!
        await page.goto(space.host.url + '/#task=' + taskId)
        const together = page.getByLabel('一起应用改稿')
        await button(together, '核对 2 份原件').click()
        await expect(together.getByLabel('差异正文')).toHaveCount(2)
        expect(disk()).toEqual([src, src])
        await button(together, '确认应用 2 份原件').click()
        await expect(together).toHaveCount(0)
        expect(disk()).toEqual([draft, draft])
        const second = conflict ? draft.replace('第二十区', '第五区') : draft + note
        writeFileSync(join(dir, paths[1]!), second)
        await page.locator('summary').filter({ hasText: '本轮变更' }).first().click()
        await submit(page, '撤回刚才两份原件的改动，保留我补的下一组时间。')
        await expect(button(page, '继续核对撤销差异')).toBeVisible()
        const group = page.getByLabel('撤销原件改动')
        await expect(group).toBeVisible()
        await page.setViewportSize({ width: 360, height: 780 })
        await space.restart()
        await page.reload()
        const nav = page.getByRole('navigation', { name: '当前可办事项' })
        await nav.getByRole('button', { name: /核对撤销差异/ }).click()
        await expect(group).toBeFocused()
        await button(group, '核对 2 份撤销差异').click()
        if (conflict) {
          await expect(group).toContainText('同一位置')
          await expect(group.getByLabel('差异正文')).toHaveCount(1)
          await expect(group.getByRole('button', { name: '确认撤销 2 份写回' })).toHaveCount(0)
          expect(disk()).toEqual([draft, second])
          await fits(page)
          await button(group, '只确认撤销「大门.txt」').scrollIntoViewIfNeeded()
          await capture(page, 'undo-conflict')
          await button(group, '只确认撤销「大门.txt」').click()
          await expect(group).toContainText('1 份原件')
          expect(disk()).toEqual([src, second])
          await page.reload()
          await button(group, '核对 1 份撤销差异').click()
          await expect(group).toContainText('同一位置')
          await fits(page)
          expect(disk()).toEqual([src, second])
          return
        }
        await expect(group.getByLabel('差异正文')).toHaveCount(2)
        await expect(group).toContainText('保留其他位置')
        await fits(page)
        expect(disk()).toEqual([draft, draft + note])
        await button(group, '确认撤销 2 份写回').scrollIntoViewIfNeeded()
        await capture(page, 'undo-group')
        await button(group, '确认撤销 2 份写回').click()
        await expect(group).toHaveCount(0)
        await expect(page.getByText(/已撤销写回并读回 2 份原件/).first()).toBeVisible()
        expect(disk()).toEqual([src, src + note])
      } finally {
        await provider.close()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )

test('select two of three actual writes in the original turn after restart and keep a later note', async ({
  page,
  space,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'sections-'))
  const paths = ['北门.txt', '南门.txt', '西门.txt']
  const src = '接待台 二层\n值班 邓\n'
  const draft = src.replace('二层', '三层')
  const note = '临时补充 茶水间有热水\n'
  const disk = () => paths.map((path) => readFileSync(join(dir, path), 'utf8'))
  paths.forEach((path) => writeFileSync(join(dir, path), src))
  const service = await chatService((_, i) => {
    if (i >= paths.length * 2) return { text: '已备好三份改稿，请检查。' }
    const name = paths[Math.floor(i / 2)]!
    return i % 2
      ? { tool: 'write_document', args: { name, body: draft.trim() } }
      : { tool: 'read_material', args: { source: name } }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    const root = await space.api.addRoot(dir)
    const taskId = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        roots: [root.id],
        text: '请把北门.txt、南门.txt 和西门.txt 三份原件中的接待台从二层改为三层，直接写回原文件。',
      })
    ).taskId!
    await page.goto(space.host.url + '/#task=' + taskId)
    const group = page.getByLabel('一起应用改稿')
    await button(group, '核对 3 份原件').click()
    await button(group, '确认应用 3 份原件').click()
    await expect.poll(disk).toEqual([draft, draft, draft])
    writeFileSync(join(dir, paths[2]!), draft + note)
    await page.goto('about:blank')
    await space.restart()
    await page.setViewportSize({ width: 381, height: 832 })
    await page.goto(space.host.url + '/#task=' + taskId)
    await page.locator('summary').filter({ hasText: '本轮变更' }).click()
    const undo = page.getByLabel('撤销原件改动')
    await button(undo, '核对 3 份撤销差异').click()
    await undo.getByRole('checkbox', { name: '撤销 南门.txt' }).uncheck()
    await expect(undo.getByLabel('差异正文')).toHaveCount(3)
    await fits(page)
    const confirm = button(undo, '确认撤销 2 份写回')
    await confirm.scrollIntoViewIfNeeded()
    await capture(page, 'select-changes')
    await confirm.click()
    await expect.poll(disk).toEqual([src, draft, src + note])
    await page.reload()
    await expect(page.getByText('已撤销写回', { exact: true })).toHaveCount(2)
    await fits(page)
  } finally {
    await service.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
