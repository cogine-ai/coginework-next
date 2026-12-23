import { englishCommand } from '../../protocol/shortcuts.ts'
import { parseCut, unpackProject } from './projects.ts'
export { parseCut } from './projects.ts'
import { type Clip, type Cut, cutSchema, isFootage, mergeClips } from '../../protocol/cut.ts'
import type { ActionOf } from '../../protocol/commands.ts'
import type { Resource } from '../../protocol/views.ts'
import type { Work, Job } from '../work.ts'
import { check } from '../errors.ts'
import { stable, type Store } from '../store.ts'
import { stash, readResource, maxResourceBytes } from './resources.ts'
import { deliver, linkFile, append } from './artifacts.ts'
import { acceptedTurn } from './actions.ts'

function prepare(db: Store, clips: Clip[]): Cut {
  const unique = new Map<string, number>()
  const assets = [...new Set(clips.map((c) => c.source))].map((id) => {
    const { name, hash, mime, size } = db.require('resources', id)
    check(isFootage(mime), 'unsupported_media', '支持 MP4、MOV、WebM、PNG、JPEG 和 WebP', 422)
    unique.set(hash, size)
    return { id, name, hash, mime }
  })
  check(
    [...unique.values()].reduce((a, b) => a + b, 0) <= maxResourceBytes - 100000,
    'project_limit',
    '短片素材合计请控制在 29 MB 以内',
  )
  const cut = cutSchema.safeParse({ format: 'cw.cut.1', clips, assets })
  check(cut.success, 'bad_cut', '请选择 1 至 12 段素材，总时长最多 120 秒，每段字幕最多 120 字', 422)
  return cut.data
}

function unpack(db: Store, ref: Resource) {
  const { project, sources } = unpackProject(db, ref, parseCut, (doc) => doc.assets)
  return prepare(
    db,
    project.clips.map((c) => ({ ...c, source: sources.get(c.source)! })),
  )
}
function linkMedia(db: Store, taskId: string, cut: Cut) {
  for (const asset of cut.assets) linkFile(db, taskId, db.require('resources', asset.id))
}
export function createCut(
  work: Work,
  job: Job,
  refs: Resource[],
  title: string,
  captions: string[] = [],
  lengths?: number[],
) {
  const turn = acceptedTurn(work, job)
  const db = work.db
  const archive = refs.length === 1 && /\.cwcut\.zip$/i.test(refs[0]!.name) ? refs[0] : undefined
  const project = archive
    ? unpack(db, archive)
    : prepare(
        db,
        refs.map((r, i) => ({
          id: 'clip-' + (i + 1),
          source: r.id,
          startMs: 0,
          durationMs: lengths?.[i] ?? 3000,
          caption: captions[i] ?? '',
          volume: 100,
        })),
      )
  const stem = (
    title.trim() ||
    archive?.name.replace(/\.cwcut\.zip$/i, '') ||
    (englishCommand(turn, '剪辑') ? 'Video' : '短片')
  )
    .replace(/[\\/:*?"<>|]/g, '-')
    .slice(0, 40)
  const out = deliver(work, job, turn.revision, {
    kind: 'cut',
    media: project.assets.map((a) => a.id),
    name: stem + '.cwcut.json',
    bytes: Buffer.from(JSON.stringify(project)),
  })
  const message = englishCommand(turn, '剪辑')
    ? (archive ? 'Opened' : 'Created') +
      ' “' +
      stem +
      '” with ' +
      project.clips.length +
      ' clips. Open the project to replace media, edit captions or export a project archive or MP4.'
    : '已' +
      (archive ? '打开' : '建立') +
      '短片工程「' +
      stem +
      '」，共 ' +
      project.clips.length +
      ' 段。打开工程可替换素材、调整字幕、下载工程包或导出 MP4。'
  return { message, id: out.id }
}
export function editCut(db: Store, a: ActionOf<'cut.edit'>) {
  const artifact = db.require('artifacts', a.artifactId)
  const prior = artifact.editions.find((e) => e.version === a.version)
  check(
    prior && artifact.kind === 'cut' && artifact.taskId === a.taskId,
    'missing_edition',
    '无法找到原工程版本',
  )
  const latest = artifact.editions.at(-1)!
  const read = (r: Resource) => parseCut(readResource(db, r))
  const current = read(latest.resource)
  const base = latest === prior ? current : read(prior.resource)
  const { conflict, clips } = mergeClips(base.clips, current.clips, a.clips)
  check(clips, 'changed_clip', (conflict ?? '工程已变更') + '，请核对最新版本')
  const merged = prepare(db, clips)
  if (stable(merged) === stable(current))
    return { taskId: a.taskId, entityId: a.artifactId, revision: artifact.version }
  linkMedia(db, a.taskId, merged)
  const ref = stash(db, artifact.name, Buffer.from(JSON.stringify(merged)))
  const row = append(db, artifact, ref)
  return { taskId: a.taskId, entityId: row.id, revision: row.version }
}

/** An agent replacement is a delivery of this attempt. User edits use editCut instead. */
export function replaceFootage(
  work: Work,
  job: Job,
  artifactId: string,
  version: number,
  segment: number,
  source: Resource,
) {
  const turn = acceptedTurn(work, job)
  const artifact = work.db.require('artifacts', artifactId)
  const prior = artifact.editions.find((e) => e.version === version)
  check(
    artifact.kind === 'cut' && artifact.taskId === job.taskId && prior,
    'missing_edition',
    '找不到指定的短片版本',
  )
  const cut = parseCut(readResource(work.db, prior.resource))
  const clip = cut.clips[segment - 1]
  check(clip, 'missing_clip', '找不到指定片段')
  clip.source = source.id
  clip.startMs = 0
  const project = prepare(work.db, cut.clips)
  return deliver(work, job, turn.revision, {
    kind: 'cut',
    artifactId,
    version,
    name: artifact.name,
    bytes: Buffer.from(JSON.stringify(project)),
    media: project.assets.map((a) => a.id),
  })
}
