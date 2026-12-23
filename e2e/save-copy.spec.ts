import { test, expect, button, submit, capture } from './fixtures.ts'
import { join } from 'node:path'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { Command } from '../src/protocol/envelope.ts'

for (const committed of [true, false]) {
  test(
    'an uncertain save ' +
      (committed
        ? 'recovers the original disk receipt after reload'
        : 'can be withdrawn before a late request arrives'),
    async ({ space, desk: p }) => {
      const dir = mkdtempSync(join(tmpdir(), 'cw-write-'))
      try {
        const root = await space.api.addRoot(dir)
        await submit(p, '/笔记 交付记录\n重要原文')
        await p.locator('.result-file').click()
        await button(p, '保存到工作目录').click()
        const dialog = p.getByRole('dialog')
        await dialog.getByLabel('目标目录').selectOption(root.id)
        await dialog.getByLabel('文件名', { exact: true }).fill('交付.md')
        const commands: Command[] = []
        await p.route('**/api/command', async (route) => {
          const cmd = route.request().postDataJSON()
          if (cmd.action?.kind !== 'artifact.publish') return route.continue()
          commands.push(cmd)
          if (committed) expect((await route.fetch()).ok()).toBeTruthy()
          await route.abort()
        })
        await p.route('**/api/command/receipt', (route) => route.abort(), { times: 1 })
        await button(dialog, '保存副本').click()
        await expect(dialog).toContainText('保存结果待核对')
        await expect(button(dialog, '保存副本')).toHaveCount(0)
        await expect(dialog).toContainText('交付.md')
        await capture(p, 'copy-pending')
        expect(commands).toHaveLength(1)
        const cmd = commands[0]!
        if (cmd.action.kind !== 'artifact.publish') throw Error()
        const { artifactId } = cmd.action
        if (committed) {
          await p.reload()
          await p.locator('.result-file').click()
          await button(p, '保存到工作目录').click()
          await expect(dialog).toContainText('保存结果待核对')
          await button(dialog, '核对保存结果').click()
          await expect(dialog).toContainText('已保存并核对')
          expect(readFileSync(join(dir, '交付.md'), 'utf8')).toContain('重要原文')
          expect(await space.api.publications(artifactId)).toHaveLength(1)
          await button(dialog, '完成').click()
          await button(p, '保存到工作目录').click()
          await expect(dialog).not.toContainText('保存结果待核对')
        } else {
          await button(dialog, '核对保存结果').click()
          await expect(dialog).toContainText('主机还没有这次保存的回执')
          await button(dialog, '撤回未接收的请求').click()
          await expect(dialog.getByLabel('文件名', { exact: true })).toHaveValue('交付.md')
          await expect(space.api.dispatch(cmd)).rejects.toMatchObject({ code: 'withdrawn' })
          expect(existsSync(join(dir, '交付.md'))).toBe(false)
          expect(await space.api.publications(artifactId)).toEqual([])
        }
        expect(commands).toHaveLength(1)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
}

test('review a saved copy before returning it to the workbench and keep the original version available', async ({
  space,
  desk: p,
}) => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-archive-'))
  try {
    const root = await space.api.addRoot(dir)
    await submit(p, '/笔记 水渠\n今天检测了 4 条支线')
    await p.locator('.result-file').click()
    await button(p, '保存到工作目录').click()
    const d = p.getByRole('dialog')
    await d.getByLabel('目标目录').selectOption(root.id)
    await d.getByLabel('文件名', { exact: true }).fill('巡检.md')
    await button(d, '保存副本').click()
    await button(d, '收回此副本').click()
    const file = join(dir, '巡检.md')
    const original = readFileSync(file)
    await expect(d).toContainText('将从工作目录移走')
    await button(d, '确认收回副本').click()
    await expect(d).toContainText('已收回到工作台')
    expect(existsSync(file)).toBe(false)
    await button(d, '另存一份').click()
    await button(d, '保存副本').click()
    await expect(d).toContainText('已保存并核对')
    expect(readFileSync(file)).toEqual(original)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
