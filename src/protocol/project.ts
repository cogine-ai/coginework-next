import { z } from './schema.ts'
import type { Artifact, Edition, Resource } from './views.ts'

const hash = z.string().regex(/^[a-f0-9]{64}$/)
export const assetSchema = z.strictObject({
  id: hash,
  hash,
  name: z.string().min(1).max(240),
  mime: z.string().max(100),
})
export type MediaAsset = z.infer<typeof assetSchema>
export function mediaAsset({ id, hash, name, mime }: Resource): MediaAsset {
  return { id, hash, name, mime }
}
export function needsBundle(artifact: Artifact, edition?: Edition) {
  return artifact.kind === 'cut' || (artifact.kind === 'design' && !!edition?.bundle)
}
export function projectName(artifact: Artifact, edition?: Edition) {
  return needsBundle(artifact, edition) ? artifact.name.replace(/\.json$/i, '.zip') : artifact.name
}
