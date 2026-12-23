import { translation } from '../i18n/language.ts'
import { tr } from '../i18n/files.ts'
import { RemoteError, type Client } from '../../src/protocol/client.ts'
import {
  pageEntries,
  type PageAddress,
  type PageEntries,
  type PageProgress,
} from '../../src/protocol/page.ts'

export type SaveEvent =
  | { type: 'saving'; draft: PageProgress & { prior?: PageEntries } }
  | { type: 'saved'; result: PageProgress }
  | { type: 'failed'; reason: string; conflict: boolean }

// One outstanding request per page. Coalesce updates while the host writes.
// Keep the exact predecessor so a reloaded tab can reconcile a lost response.
export function writeProgress(
  client: Client,
  address: PageAddress,
  revision: number,
  emit: (event: SaveEvent) => void,
) {
  let inflight: PageEntries | undefined,
    queued: PageEntries | undefined,
    conflicted = false
  async function write(value: unknown) {
    const rows = pageEntries.safeParse(value)
    if (!rows.success || conflicted) return
    queued = rows.data
    if (inflight) {
      emit({ type: 'saving', draft: { revision, entries: queued, prior: inflight } })
      return
    }
    try {
      while (queued) {
        inflight = queued
        queued = undefined
        emit({ type: 'saving', draft: { revision, entries: inflight } })
        const result = await client.pageProgress(address, { revision, entries: inflight })
        revision = result.revision
        inflight = undefined
        if (!queued) emit({ type: 'saved', result })
      }
    } catch (e) {
      conflicted = e instanceof RemoteError && e.code === 'page_conflict'
      emit({
        type: 'failed',
        conflict: conflicted,
        reason:
          e instanceof RemoteError
            ? (translation(e)?.message ?? e.message)
            : tr('暂时无法保存，重新打开后重试。'),
      })
    } finally {
      inflight = undefined
    }
  }
  return write
}
