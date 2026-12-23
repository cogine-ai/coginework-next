import { unzipSync, zipSync } from 'fflate'
import { imageSize } from 'image-size'
import { cutSchema, isFootage } from '../../protocol/cut.ts'
import { canvasSchema, type Canvas, photos, isPhoto } from '../../protocol/design.ts'
import { needsBundle, type MediaAsset } from '../../protocol/project.ts'
import type { Resource } from '../../protocol/views.ts'
import { check, WorkError } from '../errors.ts'
import { digest, type Store } from '../store.ts'
import { attach, describeResource, readResource, maxResourceBytes } from './resources.ts'

export function parseCut(bytes: Uint8Array) {
  try {
    if (bytes.length <= 64000) return cutSchema.parse(JSON.parse(new TextDecoder().decode(bytes)))
  } catch {}
  throw new WorkError('bad_cut', '暂时无法打开，请选择完整的短片工程包', 422)
}

export function parseCanvas(bytes: Uint8Array | string) {
  try {
    if (bytes.length <= 512000)
      return canvasSchema.parse(
        JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)),
      )
  } catch {}
  throw new WorkError('bad_design', '海报工程格式无效，请选择完整的 .cw.json 或 .cw.zip 文件', 422)
}

function checkPhoto(mime: string, bytes: Uint8Array) {
  try {
    const info = imageSize(bytes)
    if (
      isPhoto(mime) &&
      info.width > 0 &&
      info.height > 0 &&
      info.width * info.height <= 16_000_000 &&
      info.width <= 16384 &&
      info.height <= 16384
    )
      return
  } catch {}
  throw new WorkError('bad_photo', '请选择有效的 JPEG、PNG 或 WebP 图片，单张不超过 1600 万像素', 422)
}

function original(db: Store, asset: MediaAsset) {
  const source = db.require('resources', asset.id)
  check(
    source.hash === asset.hash && source.mime === asset.mime && source.name === asset.name,
    'changed_asset',
    '素材与原件不一致，请重新选择',
  )
  return source
}
export function checkPhotos(db: Store, doc: Canvas) {
  const unique = new Map<string, Resource>()
  for (const { source } of photos(doc)) unique.set(source.hash, original(db, source))
  check(
    [...unique.values()].reduce((n, r) => n + r.size, 0) <= 29 * 1024 * 1024,
    'project_limit',
    '海报图片合计不能超过 29 MB',
  )
  for (const ref of unique.values()) checkPhoto(ref.mime, readResource(db, ref))
}

/** Media travels by content hash, without host paths. Manifest IDs are remapped on import. */
export function packProject(db: Store, artifactId: string, version: number) {
  const a = db.require('artifacts', artifactId)
  const e = a.editions.find((e) => e.version === version)
  check(e && needsBundle(a, e), 'missing_edition', '无法找到此版本的工程')
  const bytes = readResource(db, e.resource)
  const assets =
    a.kind === 'cut' ? parseCut(bytes).assets : photos(parseCanvas(bytes)).map((l) => l.source)
  const content: Record<string, Uint8Array> = { 'project.json': bytes }
  for (const asset of assets) {
    const source = original(db, asset)
    content['media/' + asset.hash] ??= readResource(db, source)
  }
  // Stable timestamps make repeated exports of the same version byte-identical.
  return zipSync(content, { level: 0, mtime: new Date(2000, 0, 1) })
}

export function unpackProject<Document>(
  db: Store,
  ref: Resource,
  parse: (bytes: Uint8Array) => Document,
  assetsOf: (doc: Document) => MediaAsset[],
) {
  let entries: Record<string, Uint8Array>
  try {
    const seen = new Set<string>()
    let length = 0
    entries = unzipSync(readResource(db, ref), {
      filter(item) {
        const name = item.name
        length += item.originalSize
        if (
          !/^(?:project\.json|media\/[a-f0-9]{64})$/.test(name) ||
          seen.has(name) ||
          seen.size >= 13 ||
          item.compression !== 0 ||
          item.originalSize !== item.size ||
          length > maxResourceBytes
        )
          throw new Error('bad member')
        seen.add(name)
        return true
      },
    })
  } catch {
    throw new WorkError('bad_archive', '工程包已损坏或不支持此格式', 422)
  }
  const metadata = entries['project.json']
  check(metadata, 'missing_manifest', '工程包缺少项目清单')
  const project = parse(metadata)
  const assets = assetsOf(project)
  const known = new Map<string, string>()
  const checked = assets.map((a) => {
    const data = entries['media/' + a.hash]
    check(data && a.hash === digest(data), 'missing_media', '工程素材缺失或内容已变更，请重新导出')
    const candidate = describeResource(a.name, data)
    check(candidate.mime === a.mime && isFootage(candidate.mime), 'bad_media', '素材格式与清单不符')
    check(!known.has(a.id) || known.get(a.id) === candidate.id, 'bad_media', '同一素材编号指向多个文件')
    known.set(a.id, candidate.id)
    if (isPhoto(candidate.mime) && ref.name.toLowerCase().endsWith('.cw.zip'))
      checkPhoto(candidate.mime, data)
    return { name: a.name, data }
  })
  check(
    new Set(assets.map((a) => a.hash)).size + 1 === Object.keys(entries).length,
    'extra_media',
    '工程包含未使用的素材，请重新导出',
  )
  for (const item of checked) attach(db, item.name, item.data)
  return { project, sources: known }
}
