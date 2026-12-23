import { assetSchema } from './project.ts'
import { z } from './schema.ts'
const identity = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const hash = z.string().regex(/^[a-f0-9]{64}$/)
const ms = z.int().min(0).max(3_600_000)
const clip = z.strictObject({
  id: identity,
  source: hash,
  startMs: ms,
  durationMs: z.int().min(200).max(60_000),
  caption: z.string().max(120),
  volume: z.int().min(0).max(100),
})
export const timeline = z
  .array(clip)
  .min(1)
  .max(12)
  .refine((clips) => new Set(clips.map((c) => c.id)).size === clips.length)
  .refine((clips) => clips.reduce((sum, c) => sum + c.durationMs, 0) <= 120000)
export const cutSchema = z
  .strictObject({
    format: z.literal('cw.cut.1'),
    clips: timeline,
    assets: z.array(assetSchema).min(1).max(12),
  })
  .refine(
    ({ clips, assets }) =>
      new Set(assets.map((a) => a.id)).size === assets.length &&
      clips.every((c) => assets.some((a) => c.source === a.id)) &&
      assets.every((a) => clips.some((c) => a.id === c.source)),
  )
export type Clip = z.infer<typeof clip>
export type Cut = z.infer<typeof cutSchema>
export const isFootage = (mime: string) =>
  ['video/mp4', 'video/quicktime', 'video/webm', 'image/jpeg', 'image/png', 'image/webp'].includes(mime)
export const clipFields = {
  source: '素材',
  startMs: '入点',
  durationMs: '时长',
  caption: '字幕',
  volume: '音量',
} as const
/** A client sends its proposed timeline against a fixed edition. Untouched fields keep later edits. */
export function mergeClips(base: Clip[], latest: Clip[], ours: Clip[]) {
  const sequence = (clips: Clip[]) => clips.map((c) => c.id).join('/')
  const sameSet = (clips: Clip[]) =>
    clips
      .map((c) => c.id)
      .sort()
      .join('/')
  if (sameSet(base) !== sameSet(ours) || sameSet(base) !== sameSet(latest))
    return { conflict: '片段列表已改变' }
  const reordered = sequence(base) !== sequence(ours)
  if (reordered && sequence(base) !== sequence(latest) && sequence(ours) !== sequence(latest))
    return { conflict: '片段顺序已改变' }
  const clips = (reordered ? ours : latest).map((c) => ({ ...latest.find((t) => t.id === c.id)! }))
  for (const [index, clip] of clips.entries()) {
    const before = base.find((c) => c.id === clip.id)!
    const mine = ours.find((c) => c.id === clip.id)!
    // An in-point is relative to a specific source. Never transplant it onto a different one.
    if (
      mine.source !== clip.source &&
      ((mine.source !== before.source && clip.startMs !== before.startMs) ||
        (clip.source !== before.source && mine.startMs !== before.startMs))
    )
      return { conflict: `第 ${index + 1} 段的素材或入点也被修改了` }
    for (const field of Object.keys(clipFields) as (keyof typeof clipFields)[]) {
      if (mine[field] === before[field]) continue
      if (clip[field] !== before[field] && clip[field] !== mine[field])
        return { conflict: `第 ${index + 1} 段的${clipFields[field]}也被修改了` }
      Object.assign(clip, { [field]: mine[field] })
    }
  }
  return { clips }
}
