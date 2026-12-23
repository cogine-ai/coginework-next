import { comparePages } from './page-source.ts'
import { readResource } from './resources.ts'
import {
  type PageAddress,
  type PageProgress,
  type PageWrite,
  maxPageBytes,
  isPage,
  pageEntries,
} from '../../protocol/page.ts'
import { check } from '../errors.ts'
import type { Store, Actor } from '../store.ts'

/** There is one host writer. A private save does not invalidate every task
 * or emit an update to every device. Compare before replacing tab state. */
export function pageProgress(
  db: Store,
  actor: Actor,
  page: PageAddress,
  update?: PageWrite,
): PageProgress {
  const a = db.require('artifacts', page.artifactId)
  const ed = a.editions.find((e) => e.version === page.version)
  check(
    ed && isPage(ed.resource.name) && ed.resource.size <= maxPageBytes,
    'page_missing',
    '未找到这个版本的交互页。',
    404,
  )
  const key = [actor.subject, a.id, page.version] as const
  const row = db.sql
    .prepare('SELECT revision,body FROM page_progress WHERE reader=? AND artifact=? AND edition=?')
    .get(...key)
  const revision = Number(row?.revision ?? 0)
  // An unopened current edition may inherit one snapshot from the same
  // reader and artifact. GET remains read-only. A saved empty row records
  // an explicit reset and must never resurrect an older nonempty edition.
  const prior =
    !row && page.version === a.version && page.version > 1
      ? db.sql
          .prepare(
            'SELECT edition,revision,body FROM page_progress WHERE reader=? AND artifact=? AND edition<? ORDER BY edition DESC LIMIT 1',
          )
          .get(...key)
      : undefined
  const saved = prior ? pageEntries.parse(JSON.parse(String(prior.body))) : []
  const previous = saved.length ? a.editions.find((e) => e.version === prior?.edition) : undefined
  const carry =
    previous && previous.resource.size <= maxPageBytes && isPage(previous.resource.name)
      ? {
          from: previous.version,
          revision: Number(prior!.revision),
          ...comparePages(
            readResource(db, previous.resource).toString('utf8'),
            readResource(db, ed.resource).toString('utf8'),
            saved.map(([k]) => k),
          ),
        }
      : undefined
  if (!update)
    return { revision, entries: row ? JSON.parse(String(row.body)) : [], ...(carry ? { carry } : {}) }
  const conflict = '另一处已保存了更新的进度，重新打开可查看。'
  let entries: PageProgress['entries']
  let resumedFrom: number | undefined
  if ('choice' in update) {
    check(
      !row && carry && carry.from === update.from && carry.revision === update.revision,
      'page_conflict',
      conflict,
    )
    check(
      update.choice !== 'resume' || carry.compatible,
      'check_progress',
      '请先确认新版页面的字段含义和单位。',
    )
    const rename = carry.rename
    entries =
      update.choice === 'empty'
        ? []
        : pageEntries.parse(
            saved.map(([key, value]) => [rename && rename.from === key ? rename.to : key, value]),
          )
    if (entries.length) resumedFrom = carry.from
  } else {
    entries = update.entries
    const same = row?.body === JSON.stringify(entries)
    if (same || (!row && !entries.length && !carry)) return { revision, entries }
    check(!carry && update.revision === revision, 'page_conflict', conflict)
  }
  const body = JSON.stringify(entries)
  const limit = db.sql
    .prepare('SELECT coalesce(sum(octet_length(body)),0) AS size FROM page_progress WHERE reader=?')
    .get(actor.subject)!
  check(
    !entries.length ||
      Number(limit.size) - Buffer.byteLength(String(row?.body ?? '')) + Buffer.byteLength(body) <=
        32 * 1024 * 1024,
    'storage_full',
    '个人进度空间已满，请清理不再需要的页面进度。',
    413,
  )
  db.sql
    .prepare(
      `INSERT INTO page_progress(reader,artifact,edition,revision,body) VALUES(?,?,?,?,?)
 ON CONFLICT(reader,artifact,edition) DO UPDATE SET revision=excluded.revision,body=excluded.body`,
    )
    .run(...key, revision + 1, body)
  return { revision: revision + 1, entries, ...(resumedFrom ? { resumedFrom } : {}) }
}
