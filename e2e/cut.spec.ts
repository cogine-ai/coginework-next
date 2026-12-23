import { test, expect, button, fits, capture } from './fixtures.ts'
import { canRender, footage } from '../test/fixtures/media.ts'
import { readFileSync } from 'node:fs'
import { unzipSync } from 'fflate'

test('replace just the second clip from one window while another edits its caption, play, render and re-open', async ({
  desk: p,
  space,
  context,
}) => {
  test.skip(!canRender, 'FFmpeg and ffprobe are required to generate the test video')
  const clip = (name: string, color: string, pitch: number) => ({
    name,
    mimeType: 'video/mp4',
    buffer: footage(space.root, name, color, pitch),
  })
  const originals = [clip('片头.mp4', '0x124766', 440), clip('活动.mp4', '0xb45126', 554)]
  const next = clip('新素材.mp4', '0x207d70', 880)
  await button(p, '使用方法').click()
  const choose = p.waitForEvent('filechooser')
  await p.getByRole('menuitem', { name: /制作短片/ }).click()
  await (await choose).setFiles(originals)
  await expect(p.locator('.attachments .file-link')).toHaveCount(2)
  await p.getByLabel('工作要求').fill('/剪辑 周末活动\n开幕\n初版说明')
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  const second = await context.newPage()
  await second.goto(p.url())
  await second.locator('.result-file').click()
  for (const tab of [p, second]) await button(tab, '片段 2').click()
  await p.getByLabel('选择替换素材').setInputFiles(next)
  await expect(p.locator('.cut .line').getByText('新素材.mp4')).toBeVisible()
  await second.getByLabel('片段字幕').fill('人工字幕 · 原样保留')
  await button(second, '保存工程').click()
  await expect(second.getByLabel('选择成果版本')).toHaveValue('2')
  await expect(p.locator('.cut')).toContainText('已有第 2 版')
  await button(p, '保存工程').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('3')
  await expect(p.getByLabel('片段字幕')).toHaveValue('人工字幕 · 原样保留')
  await expect(p.locator('.cut')).toContainText('新素材.mp4')
  await second.close()
  await button(p, '从选中片段预览').click()
  await expect
    .poll(() => p.locator('.cut video').evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0.04)
  await button(p, '停止预览').click()
  await fits(p)
  await capture(p, 'cut')
  const bundle = p.waitForEvent('download')
  await p.getByLabel('下载工程包', { exact: true }).click()
  const file = await bundle
  const bytes = readFileSync(await file.path())
  expect(Object.keys(unzipSync(bytes))).toHaveLength(3)
  await button(p, '导出 MP4').click()
  await expect(p.locator('.answer').last()).toContainText('已导出', { timeout: 18000 })
  await p.locator('.result-file').last().click()
  await expect(p.locator('video.movie')).toBeVisible()
  await expect
    .poll(() => p.locator('video.movie').evaluate((m: HTMLVideoElement) => m.duration))
    .toBeCloseTo(6, 1)
  await button(p, '新建任务').click()
  await p
    .getByLabel('添加文件')
    .setInputFiles({ name: '交付.cwcut.zip', mimeType: 'application/zip', buffer: bytes })
  await expect(p.locator('.attachments')).toContainText('交付.cwcut.zip')
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  await button(p, '片段 2').click()
  await expect(p.getByLabel('片段字幕')).toHaveValue('人工字幕 · 原样保留')
  await expect(p.locator('.cut')).toContainText('新素材.mp4')
  const duration = p.getByLabel('时长（秒）', { exact: true })
  await duration.fill('2.7')
  await expect(button(p, '保存工程')).toBeEnabled()
  await button(p, '撤销片段修改').click()
  await expect(duration).toHaveValue('3')
  await p.getByLabel('片段字幕').fill('重新打开后修改')
  await button(p, '保存工程').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  await p.setViewportSize({ width: 390, height: 844 })
  await fits(p)
})
