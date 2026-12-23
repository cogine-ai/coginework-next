import { tr } from '../i18n/editors.ts'
import { type Canvas, photos, toSvg, type PhotoLayer } from '../../src/protocol/design.ts'
import { client } from '../state/session.ts'

function encode(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1]!)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}
async function svg(data: Canvas) {
  const images = new Map<string, string>()
  for (const { source } of photos(data)) {
    if (images.has(source.id)) continue
    const bytes = await client.download(source.id)
    images.set(source.id, await encode(new Blob([bytes])))
  }
  return new Blob([toSvg(data, images)], { type: 'image/svg+xml' })
}
async function paint(ctx: CanvasRenderingContext2D, l: PhotoLayer) {
  const image = new Image()
  image.src = client.asset(l.source.id, true)
  await image.decode()
  const scale = (l.fit === 'cover' ? Math.max : Math.min)(
    l.width / image.naturalWidth,
    l.height / image.naturalHeight,
  )
  const w = image.naturalWidth * scale,
    h = image.naturalHeight * scale
  ctx.save()
  ctx.beginPath()
  ctx.rect(l.x, l.y, l.width, l.height)
  ctx.clip()
  ctx.drawImage(image, l.x + (l.width - w) / 2, l.y + (l.height - h) / 2, w, h)
  ctx.restore()
}
async function png(data: Canvas) {
  const canvas = document.createElement('canvas')
  canvas.width = data.width
  canvas.height = data.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error(tr('无法创建画布，请尝试导出 SVG'))
  ctx.fillStyle = data.background
  ctx.fillRect(0, 0, data.width, data.height)
  await document.fonts.ready
  for (const l of data.layers) {
    if (l.type === 'image') {
      await paint(ctx, l)
      continue
    }
    ctx.fillStyle = l.color
    if (l.type === 'text') {
      ctx.font = (l.bold ? '700 ' : '400 ') + l.size + 'px system-ui, sans-serif'
      ctx.fillText(l.text, l.x, l.y)
      continue
    }
    ctx.beginPath()
    if (l.type === 'circle') ctx.arc(l.x, l.y, l.radius, 0, Math.PI * 2)
    else ctx.roundRect(l.x, l.y, l.width, l.height, l.radius)
    ctx.fill()
  }
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((file) => {
      canvas.width = canvas.height = 0
      if (file) resolve(file)
      else reject(new Error(tr('此设备暂时无法导出 PNG，请尝试导出 SVG')))
    }, 'image/png'),
  )
}
export async function exportPoster(data: Canvas, format: 'png' | 'svg') {
  const file = format === 'png' ? await png(data) : await svg(data)
  const url = URL.createObjectURL(file)
  const link = document.createElement('a')
  link.href = url
  const name = data.layers
    .find((l) => l.type === 'text')
    ?.text.trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .slice(0, 40)
  link.download = (name || tr('设计')) + '.' + format
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 5000)
}
