import { assetSchema, type MediaAsset } from './project.ts'
import { z } from './schema.ts'
const ink = z.string().regex(/^#[a-fA-F0-9]{6}$/)
const point = z.number().min(-4000).max(8000)
const position = { id: z.string().min(1).max(60), x: point, y: point }
const shape = { ...position, color: ink }
export const maxPhotos = 6
export const isPhoto = (mime: string) => ['image/png', 'image/jpeg', 'image/webp'].includes(mime)
export const canvasSchema = z
  .strictObject({
    format: z.enum(['cw.canvas.1', 'cw.canvas.2']),
    width: z.number().int().min(200).max(4096),
    height: z.number().int().min(200).max(4096),
    background: ink,
    layers: z
      .array(
        z.discriminatedUnion('type', [
          z.strictObject({
            ...shape,
            type: z.literal('text'),
            text: z.string().max(200),
            size: z.number().min(6).max(500),
            bold: z.boolean(),
          }),
          z.strictObject({
            ...shape,
            type: z.literal('rect'),
            width: point.nonnegative(),
            height: point.nonnegative(),
            radius: point.nonnegative(),
          }),
          z.strictObject({ ...shape, type: z.literal('circle'), radius: point.nonnegative() }),
          z.strictObject({
            ...position,
            type: z.literal('image'),
            source: assetSchema.refine((v) => isPhoto(v.mime)),
            width: point.positive(),
            height: point.positive(),
            fit: z.enum(['cover', 'contain']),
          }),
        ]),
      )
      .min(1)
      .max(80),
  })
  .refine((d) => new Set(d.layers.map((l) => l.id)).size === d.layers.length)
  .refine((d) => {
    const count = d.layers.filter((l) => l.type === 'image').length
    return count <= maxPhotos && count > 0 === (d.format === 'cw.canvas.2')
  })
export type Canvas = z.infer<typeof canvasSchema>
export type Layer = Canvas['layers'][number]
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export type PhotoLayer = Extract<Layer, { type: 'image' }>
export const photos = (canvas: Canvas) => canvas.layers.filter((l) => l.type === 'image')
export const aspect = (layer: PhotoLayer) =>
  layer.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'
export function toSvg(doc: Canvas, images: ReadonlyMap<string, string> = new Map()) {
  const shapes = doc.layers
    .map((l) => {
      if (l.type === 'image') {
        const encoded = images.get(l.source.id)
        if (!encoded || !isPhoto(l.source.mime) || /[^a-zA-Z0-9+/=]/.test(encoded))
          throw new Error('无法读取海报图片，请重新打开工程')
        return `<image x="${l.x}" y="${l.y}" width="${l.width}" height="${l.height}" preserveAspectRatio="${aspect(l)}" href="data:${l.source.mime};base64,${encoded}"/>`
      }
      const fill = `fill="${l.color}"`
      if (l.type === 'circle') return `<circle cx="${l.x}" cy="${l.y}" r="${l.radius}" ${fill}/>`
      if (l.type === 'rect')
        return `<rect x="${l.x}" y="${l.y}" width="${l.width}" height="${l.height}" rx="${l.radius}" ${fill}/>`
      return `<text x="${l.x}" y="${l.y}" ${fill} font-family="system-ui, sans-serif" font-weight="${l.bold ? 700 : 400}" font-size="${l.size}">${escape(l.text)}</text>`
    })
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${doc.width}" height="${doc.height}" viewBox="0 0 ${doc.width} ${doc.height}"><rect width="100%" height="100%" fill="${doc.background}"/>${shapes}</svg>`
}
export function poster(title: string, caption: string, assets: MediaAsset[] = []): Canvas {
  const size = Math.min(92, Math.floor(920 / Math.max(1, [...title].length)))
  const result: Canvas = {
    format: 'cw.canvas.1',
    width: 1080,
    height: 760,
    background: '#172F42',
    layers: [
      { id: 'disc', type: 'circle', color: '#F4BD74', x: 797, y: 176, radius: 235 },
      { id: 'fold', type: 'circle', color: '#D36C5A', x: 638, y: 138, radius: 148 },
      {
        id: 'edge',
        type: 'rect',
        color: '#4EA79B',
        x: -28,
        y: 305,
        width: 686,
        height: 90,
        radius: 45,
      },
      { id: 'dot', type: 'circle', color: '#F4E8D1', x: 93, y: 99, radius: 22 },
      {
        id: 'title',
        type: 'text',
        text: [...title].slice(0, 56).join(''),
        x: 72,
        y: 555,
        size: Math.max(16, size),
        bold: true,
        color: '#FFFAE8',
      },
      {
        id: 'caption',
        type: 'text',
        text: [...caption].slice(0, 64).join(''),
        x: 76,
        y: 655,
        size: Math.max(14, Math.min(32, Math.floor(910 / Math.max(1, [...caption].length)))),
        bold: false,
        color: '#D2E6E0',
      },
    ],
  }
  if (assets.length) {
    const rows = assets.length <= 3 ? 1 : 2
    const columns = Math.ceil(assets.length / rows)
    const gallery: PhotoLayer[] = assets.map((source, index) => {
      const row = Math.floor(index / columns)
      const count = Math.min(columns, assets.length - row * columns)
      const width = 1080 / count
      return {
        id: 'photo-' + (index + 1),
        type: 'image',
        source,
        x: width * (index % columns),
        y: (420 / rows) * row,
        width: width - (index % columns === count - 1 ? 0 : 6),
        height: 420 / rows - (row === rows - 1 ? 0 : 6),
        fit: 'cover',
      }
    })
    result.format = 'cw.canvas.2'
    result.layers = [
      ...gallery,
      { id: 'mark', type: 'rect', color: '#F4BD74', x: 72, y: 458, width: 72, height: 8, radius: 4 },
      ...result.layers.filter((l) => l.type === 'text').map((l) => ({ ...l, y: l.y + 26 })),
    ]
  }
  return result
}
