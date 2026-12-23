import { createCanvas, loadImage } from '@napi-rs/canvas'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Page } from '@playwright/test'
import { unzipSync } from 'fflate'
import { test, button, expect, fits, capture } from './fixtures.ts'

// Two distinct files with one basename make stale references detectable in the rendered pixels.
function tile(sky: string, shore: string) {
  const canvas = createCanvas(537, 420)
  const c = canvas.getContext('2d')
  c.fillStyle = sky
  c.fillRect(0, 0, 537, 420)
  c.fillStyle = '#fff1ba'
  c.beginPath()
  c.arc(366, 140, 62, 0, 2 * Math.PI)
  c.fill()
  c.fillStyle = shore
  c.beginPath()
  c.moveTo(0, 340)
  c.lineTo(220, 175)
  c.lineTo(428, 350)
  c.lineTo(537, 300)
  c.lineTo(537, 420)
  c.lineTo(0, 420)
  c.fill()
  return { name: '海岸.png', mimeType: 'image/png', buffer: canvas.toBuffer('image/png') }
}
async function download(p: Page, label: string, ext: string) {
  const [file] = await Promise.all([
    p.waitForEvent('download'),
    (label === '下载工程包' ? p.getByRole('link', { name: label }) : button(p, label)).click(),
  ])
  expect(file.suggestedFilename()).toMatch(new RegExp('\\.' + ext + '$'))
  if (process.env.CW_EVIDENCE) await file.saveAs(join(process.env.CW_EVIDENCE, 'web', 'shore.' + ext))
  return readFileSync(await file.path())
}
test('poster preserves photo identities in downloaded pixels, embedded SVG and portable layers', async ({
  desk: p,
}) => {
  const left = tile('#6897b0', '#255377')
  const right = tile('#dc885b', '#934449')
  await p.getByLabel('添加文件', { exact: true }).setInputFiles([left, tile('#102030', '#807060')])
  await expect(p.locator('.attachments .file-link')).toHaveCount(2)
  await p.getByLabel('工作要求').fill('/海报 海岸展览\n周日开放 · 望海画廊')
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  await expect(p.locator('.canvas image')).toHaveCount(2)
  await p.getByLabel('图层文字').fill('海上光影')
  await button(p, '图片 2 · 海岸.png').click()
  const choose = p.waitForEvent('filechooser')
  await button(p, '替换图片').click()
  await (await choose).setFiles(right)
  await expect(button(p, '保存')).toBeEnabled()
  await button(p, '撤销图层修改').click()
  await button(p, '重做图层修改').click()
  await button(p, '保存').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  await expect(p.getByLabel('海报画布')).toContainText('海上光影')
  await capture(p, 'photo-layers')
  const png = await loadImage(await download(p, '导出 PNG', 'png'))
  expect([png.width, png.height]).toEqual([1080, 760])
  const c = createCanvas(1080, 760).getContext('2d')
  c.drawImage(png, 0, 0)
  expect([...c.getImageData(101, 101, 1, 1).data]).toEqual([104, 151, 176, 255])
  expect([...c.getImageData(701, 101, 1, 1).data]).toEqual([220, 136, 91, 255])
  const svg = (await download(p, '导出 SVG', 'svg')).toString()
  expect(svg).toContain(left.buffer.toString('base64'))
  expect(svg).toContain(right.buffer.toString('base64'))
  expect(svg).not.toContain('/api/resources')
  const zip = await download(p, '下载工程包', 'cw.zip')
  expect(Object.keys(unzipSync(zip))).toHaveLength(3)
  await button(p, '新建任务').click()
  await p
    .getByLabel('添加文件', { exact: true })
    .setInputFiles({ name: '照片.cw.zip', mimeType: 'application/zip', buffer: zip })
  await expect(p.locator('.attachments .file-link')).toHaveCount(1)
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  await expect(p.getByLabel('海报画布')).toContainText('海上光影')
  await p.setViewportSize({ width: 375, height: 790 })
  await button(p, '图片 1 · 海岸.png').click()
  await p.getByLabel('适配方式').selectOption('contain')
  await button(p, '保存').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  await expect(p.locator('.canvas image').first()).toHaveAttribute(
    'preserveAspectRatio',
    'xMidYMid meet',
  )
  await button(p, '图片 1 · 海岸.png').click()
  await capture(p, 'photo-phone')
  await fits(p)
})

test('moving an older design into a portable project preserves the original and shares only the selected version', async ({
  desk: p,
}) => {
  await p.evaluate(() => {
    Object.defineProperties(navigator, {
      canShare: { value: (input: ShareData) => input.files?.length === 1 },
      share: {
        value: async (input: ShareData) => {
          const f = input.files![0]!
          sessionStorage.setItem(
            'test-project',
            JSON.stringify({
              keys: Object.keys(input),
              name: f.name,
              type: f.type,
              bytes: Array.from(new Uint8Array(await f.arrayBuffer())),
            }),
          )
        },
      },
    })
  })
  await p.getByText('设计海报').click()
  await button(p, '发送').click()
  await p.locator('.result-file').click()
  await expect(p.getByLabel('下载原件', { exact: true })).toBeVisible()
  const choose = p.waitForEvent('filechooser')
  await button(p, '添加图片').click()
  await (await choose).setFiles(tile('#334455', '#445566'))
  await expect(button(p, '图片 1 · 海岸.png')).toBeVisible()
  await button(p, '添加文字').click()
  await p.getByLabel('图层文字').fill('手工添加')
  await button(p, '保存').click()
  await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
  await expect(p.getByLabel('海报画布')).toContainText('手工添加')
  await button(p, '分享工程包').click()
  await expect(button(p, '打开系统分享')).toBeEnabled()
  expect(await p.evaluate(() => sessionStorage.getItem('test-project'))).toBeNull()
  await button(p, '打开系统分享').click()
  await expect(p.getByRole('dialog')).toHaveCount(0)
  const sent = JSON.parse(await p.evaluate(() => sessionStorage.getItem('test-project')!))
  expect(sent.keys).toEqual(['files'])
  expect(sent.type).toBe('application/zip')
  expect(sent.name).toMatch(/\.cw\.zip$/)
  const files = unzipSync(new Uint8Array(sent.bytes))
  expect(Object.keys(files)).toHaveLength(2)
  expect(Buffer.from(files['project.json']!).toString()).toContain('手工添加')
  await p.getByLabel('选择成果版本').selectOption('1')
  await expect(p.getByLabel('下载原件', { exact: true })).toBeVisible()
  await expect(p.getByLabel('海报画布')).not.toContainText('手工添加')
  await expect(p.locator('.canvas image')).toHaveCount(0)
})
