import { englishCommand } from '../../protocol/shortcuts.ts'
import type { ActionOf } from '../../protocol/commands.ts'
import {
  canvasSchema,
  maxPhotos,
  photos,
  poster,
  type Canvas,
  type Layer,
} from '../../protocol/design.ts'
import { mediaAsset } from '../../protocol/project.ts'
import type { Resource } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import { stable, type Store } from '../store.ts'
import type { Job, Work } from '../work.ts'
import { acceptedTurn } from './actions.ts'
import { append, deliver, linkFile, draftCopy } from './artifacts.ts'
import { checkPhotos, parseCanvas, unpackProject } from './projects.ts'
import { readResource, stash } from './resources.ts'

function encode(doc: Canvas) {
  // A project is always fully readable on its first text preview page.
  const compact = JSON.stringify(doc)
  check(compact.length <= 64000, 'bad_design', '海报文字过多，请精简部分图层')
  const text = JSON.stringify(doc, null, 2)
  return Buffer.from(text.length <= 64000 ? text : compact)
}
function linkImages(db: Store, taskId: string, doc: Canvas) {
  for (const l of photos(doc)) linkFile(db, taskId, db.require('resources', l.source.id))
}
function savePoster(
  work: Work,
  job: Job,
  doc: Canvas,
  name: string,
  target?: { artifactId: string; version: number },
) {
  const turn = acceptedTurn(work, job)
  checkPhotos(work.db, doc)
  const bytes = encode(doc)
  const result = deliver(work, job, turn.revision, {
    name,
    kind: 'design',
    bytes,
    media: photos(doc).map((l) => l.source.id),
    bundle: doc.format === 'cw.canvas.2' ? true : undefined,
    ...target,
  })
  return result
}

export function makePoster(
  work: Work,
  job: Job,
  title: string,
  caption: string,
  refs: Resource[] = [],
) {
  check(refs.length <= maxPhotos, 'bad_design', '海报最多放 6 张照片')
  const doc = poster(title, caption, refs.map(mediaAsset))
  const name =
    (title
      .trim()
      .replace(/[\\/:*?"<>|]/g, '-')
      .slice(0, 32) || '海报') + '.cw.json'
  const artifact = savePoster(work, job, doc, name)
  const turn = work.current(job)
  if (englishCommand(turn, '海报'))
    return (
      'Created “' +
      (refs.length ? artifact.name.replace(/\.json$/, '.zip') : artifact.name) +
      '”. Edit individual layers and export as PNG or SVG.'
    )
  return (
    '已创建「' +
    (refs.length ? artifact.name.replace(/\.json$/, '.zip') : artifact.name) +
    '」，可单独修改图层并导出 PNG 或 SVG。'
  )
}
export function openPoster(work: Work, job: Job, ref: Resource) {
  const db = work.db
  let doc: Canvas
  if (/\.cw\.zip$/i.test(ref.name)) {
    const { project, sources } = unpackProject(db, ref, parseCanvas, (d) =>
      photos(d).map((l) => l.source),
    )
    for (const image of photos(project)) {
      image.source = mediaAsset(db.require('resources', sources.get(image.source.id)!))
    }
    doc = project
  } else {
    check(ref.size <= 512000, 'bad_design', '请选择有效的海报工程')
    doc = parseCanvas(readResource(db, ref))
    check(
      !photos(doc).length,
      'missing_media',
      '含图片的海报需要携带素材，请在原任务下载 .cw.zip 工程包',
    )
  }
  savePoster(work, job, doc, ref.name.replace(/\.zip$/i, '.json'))
  return '已重新打开「' + ref.name + '」，保留了 ' + doc.layers.length + ' 个图层。'
}

export function replacePhoto(
  work: Work,
  job: Job,
  artifactId: string,
  version: number,
  index: number,
  source: Resource,
) {
  const a = work.db.require('artifacts', artifactId)
  const edition = a.editions.find((e) => e.version === version)
  check(
    a.taskId === job.taskId && a.kind === 'design' && edition,
    'missing_edition',
    '请选择当前任务里的海报版本',
  )
  const doc = parseCanvas(readResource(work.db, edition.resource))
  const layer = photos(doc)[index - 1]
  check(layer, 'missing_layer', '找不到要替换的图片图层')
  layer.source = mediaAsset(source)
  const result = savePoster(work, job, doc, a.name, { artifactId, version })
  return '已替换第 ' + index + ' 张照片，保留其余图层和手工排版。工程版本 ' + result.version
}

function choose<T>(base: T, current: T, draft: T) {
  if (stable(base) === stable(draft)) return current
  check(
    stable(current) === stable(base) || stable(current) === stable(draft),
    'changed_artifact',
    '两端已修改同一图层属性，请先核对最新版本',
  )
  return draft
}

/** Preserve independent edits. Source descriptors and layer order are indivisible choices. */
function merge(base: Canvas, current: Canvas, draft: Canvas): Canvas {
  const shape = (doc: Canvas) => doc.layers.map((l) => [l.id, l.type])
  const layout = choose(shape(base), shape(current), shape(draft))
  const merged: Layer[] = []
  for (const id of new Set([...base.layers, ...current.layers, ...draft.layers].map((l) => l.id))) {
    const prior = base.layers.find((l) => l.id === id)
    const now = current.layers.find((l) => l.id === id)
    const edit = draft.layers.find((l) => l.id === id)
    if (!prior || !now || !edit || prior.type !== now.type || prior.type !== edit.type) {
      const value = choose(prior, now, edit)
      if (value) merged.push(value)
      continue
    }
    const result: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(prior)) {
      result[k] = choose(v, Reflect.get(now, k), Reflect.get(edit, k))
    }
    merged.push(result as Layer)
  }
  const layers = layout.map(([id]) => merged.find((l) => l.id === id))
  return canvasSchema.parse({
    format: layers.some((l) => l?.type === 'image') ? 'cw.canvas.2' : 'cw.canvas.1',
    layers,
    width: choose(base.width, current.width, draft.width),
    height: choose(base.height, current.height, draft.height),
    background: choose(base.background, current.background, draft.background),
  })
}

export function editPoster(db: Store, a: ActionOf<'artifact.edit'>) {
  const artifact = db.require('artifacts', a.artifactId)
  const base = artifact.editions.find((e) => e.version === a.version)
  check(
    artifact.kind === 'design' && artifact.taskId === a.taskId && base,
    'missing_edition',
    '找不到海报版本',
  )
  const latest = artifact.editions.at(-1)!
  const draft = parseCanvas(a.text)
  const destination = a.asCopy ? draftCopy(artifact, a.version) : artifact
  let doc = draft
  if (!a.asCopy) {
    const current = parseCanvas(readResource(db, latest.resource))
    if (latest !== base) doc = merge(parseCanvas(readResource(db, base.resource)), current, draft)
    if (stable(doc) === stable(current)) {
      check(latest === base, 'changed_artifact', '工程已更新，请查看最新版本')
      return { taskId: a.taskId, entityId: artifact.id, revision: artifact.version }
    }
  }
  checkPhotos(db, doc)
  const file = stash(db, destination.name, encode(doc))
  linkImages(db, a.taskId, doc)
  const row = append(db, destination, file, { bundle: doc.format === 'cw.canvas.2' ? true : undefined })
  return { taskId: a.taskId, entityId: row.id, revision: row.version }
}
