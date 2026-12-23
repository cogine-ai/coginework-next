import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { sampleBackup } from '../test/fixtures/backup.ts'
import { fixture, backedChat } from '../test/fixtures/legacy.ts'
import { test, expect, button, submit, capture, fits } from './fixtures.ts'

test('CLI preview is read-only, browser resumes a visible copy without writing the old chat', async ({
  page: p,
}) => {
  const temp = mkdtempSync(join(tmpdir(), 'cw-upgrade-'))
  const root = join(temp, 'new'),
    from = join(temp, 'old')
  fixture(from, 'north')
  backedChat(from, 'north')
  const run = (...args: string[]) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          'dist/host/main.js',
          'import',
          from,
          '--source',
          'fixture',
          '--space',
          'user',
          '--home',
          root,
          ...args,
        ],
        { encoding: 'utf8' },
      ),
    )
  const server: typeof import('../src/host/server.ts') = await import(
    new URL('../dist/host/server.js', import.meta.url).href
  )
  const models: typeof import('../src/host/runtime/models.ts') = await import(
    new URL('../dist/host/runtime/models.js', import.meta.url).href
  )
  const dry = run()
  expect(existsSync(root)).toBe(false)
  const done = run('--apply')
  expect(dry.mapping).toEqual(done.mapping)
  expect(done.attachments).toMatchObject({ inputs: 1, outputs: 1 })
  rmSync(from, { recursive: true, force: true })
  const host = await server.startHost({
    root,
    port: 0,
    catalog: await models.discoverModels({ CW_OFFLINE: '1' }),
  })
  try {
    await p.goto(host.url)
    await button(p, '选择助手').click()
    await p.getByRole('menuitem', { name: /同名助手.*north/ }).click()
    await expect(p.locator('.nav-task').filter({ hasText: 'north 的复盘' })).toHaveCount(3)
    await p.getByTitle('north 的复盘 · fixture / shared-id', { exact: true }).click()
    await expect(p.locator('.answer')).toContainText('报价已整理')
    await expect(p.getByLabel('工作要求')).toHaveCount(0)
    await p.locator('.human .file-link').click()
    await expect(p.locator('.sheet')).toContainText('杏子')
    await button(p, '收起资料栏').click()
    await p.locator('.result-file').click()
    await expect(p.locator('.doc-scroll')).toContainText('杏子单价 78')
    await expect(button(p, '编辑')).toHaveCount(0)
    await capture(p, 'import-with-files')
    await button(p, '收起资料栏').click()
    await button(p, '用可见的已完成对话继续').click()
    await p.locator('.result-file').click()
    await button(p, '编辑').click()
    await p.getByLabel('编辑正文').fill('分叉修订 75')
    await button(p, '保存').click()
    await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
    await button(p, '收起资料栏').click()
    await submit(p, '/提醒 新分支')
    await expect(p.locator('.answer').last()).toContainText('新分支')
    await p.locator('.parent-link').click()
    await expect(p.locator('.answer')).toHaveCount(1)
    await p.locator('.result-file').click()
    await expect(p.locator('.doc-scroll')).toContainText('杏子单价 78')
    await expect(p.getByLabel('选择成果版本')).toHaveValue('1')
    await expect(p.locator('.answer')).toContainText('报价已整理')
  } finally {
    await p.close()
    await host.close()
    rmSync(temp, { recursive: true, force: true })
  }
})

test('live ZIP preview, missing final acknowledgement, resume original and safe reimport', async ({
  desk: p,
  space,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'example-backup-'))
  const file = {
    name: '工作备份.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(sampleBackup(root)),
  }
  rmSync(root, { force: true, recursive: true })
  const dialog = p.getByRole('dialog')
  async function review() {
    await button(p, '设置').click()
    await dialog.getByRole('button', { name: /导入旧版工作/ }).click()
    await p.getByLabel('选择旧版备份').setInputFiles(file)
    await p.getByLabel('来源名称').fill('办公电脑')
    await button(dialog, '预览备份').click()
    await expect(dialog).toHaveAccessibleName('核对导入内容')
    await expect(dialog).toContainText('交付原件')
  }
  await review()
  expect((await space.api.home()).agents).toHaveLength(1)
  await capture(p, 'import-preview')
  await fits(p)
  // Let the browser transmit the real File. Forwarding a WebKit upload through
  // route.fetch() can replace its binary body with an empty one.
  await p.evaluate(() => {
    const send = window.fetch.bind(window)
    let attempts = 0
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname !== '/api/import' || !url.searchParams.has('ticket') || init?.method !== 'POST')
        return send(input, init)
      sessionStorage.setItem('confirmations', String(++attempts))
      const result = await send(input, init)
      if (attempts !== 1) return result
      await result.arrayBuffer()
      sessionStorage.setItem(
        'dropped',
        JSON.stringify({ status: result.status, ticket: url.searchParams.get('ticket') }),
      )
      throw new TypeError('Simulated loss of the confirmation response')
    }
  })
  await button(dialog, '确认导入').click()
  await expect(dialog).toHaveAccessibleName('已导入旧版工作')
  expect(await p.evaluate(() => sessionStorage.getItem('confirmations'))).toBe('1')
  const dropped = await p.evaluate(() => JSON.parse(sessionStorage.getItem('dropped')!))
  expect(dropped.status).toBe(200)
  expect((await space.api.importResult(dropped.ticket))?.mode).toBe('applied')
  await button(dialog, '打开工作记录').click()
  await expect(p.locator('.answer')).toContainText('报价已整理')
  const home = await space.api.home()
  expect(home.agents).toHaveLength(2)
  expect(home.schedules.every((x) => !x.enabled)).toBeTruthy()
  await review()
  await expect(dialog).toContainText('没有要新增或补齐的记录')
  await expect(button(dialog, '确认导入')).toBeDisabled()
  expect((await space.api.home()).agents).toHaveLength(2)
})

test('old work rules are a private reference until the owner saves a selected fragment', async ({
  desk: p,
  space,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-rules-'))
  const chosen = '按门店分开核算。'
  const rules = chosen + '\n旧版脚本占位内容，不应进入提示。'
  const bytes = sampleBackup(root, { 'data/workspaces/north/AGENTS.md': Buffer.from(rules) })
  rmSync(root, { recursive: true, force: true })
  const dialog = p.getByRole('dialog')
  await button(p, '设置').click()
  await dialog.getByRole('button', { name: /导入旧版工作/ }).click()
  await p
    .getByLabel('选择旧版备份')
    .setInputFiles({ name: '助手.zip', mimeType: 'application/zip', buffer: Buffer.from(bytes) })
  await p.getByLabel('来源名称').fill('本地归档')
  await p.getByLabel('同时导入助手的个人偏好和记忆').check()
  await button(dialog, '预览备份').click()
  await expect(dialog).toContainText('AGENTS.md')
  await button(dialog, '确认导入').click()
  await expect(dialog).toHaveAccessibleName('已导入旧版工作')
  await button(dialog, '关闭').click()
  const imported = async () => (await space.api.home()).agents.find((a) => a.legacy?.agent === 'north')!
  const initial = await imported()
  expect(initial.instructions).toBe('整理材料')
  expect(JSON.stringify(initial)).not.toContain(chosen)
  expect((await space.api.legacyGuide(initial.id)).text).toBe(rules)
  await button(p, '我的助手').click()
  await button(p, '编辑 同名助手').click()
  await dialog.getByText('查看旧版工作规则').click()
  const original = dialog.getByLabel('旧版工作规则原文')
  await expect(original).toHaveValue(rules)
  await original.scrollIntoViewIfNeeded()
  const box = (await original.boundingBox())!
  // Drag across just the first line, including in WebKit where a read-only
  // textarea does not respond to Shift+ArrowRight.
  await p.mouse.move(box.x + 9, box.y + 19)
  await p.mouse.down()
  await p.mouse.move(box.x + box.width - 24, box.y + 19, { steps: 9 })
  await p.mouse.up()
  await expect(dialog.getByText(`已选 ${chosen.length} 字`)).toBeVisible()
  await button(dialog, '加入工作说明').click()
  await expect(dialog.getByRole('textbox', { name: '工作说明', exact: true })).toHaveValue(
    '整理材料\n\n' + chosen,
  )
  expect((await imported()).instructions).toBe('整理材料')
  await fits(p)
  await capture(p, 'import-rules')
  await button(dialog, '保存').click()
  await expect(dialog).toHaveAccessibleName('我的助手')
  expect((await imported()).instructions).toBe('整理材料\n\n' + chosen)
  expect((await space.api.legacyGuide(initial.id)).text).toBe(rules)
})
