import { tr } from '../i18n/files.ts'
import {
  pageEntries,
  type PageAddress,
  type PageEntries,
  type PageProgress,
} from '../../src/protocol/page.ts'
import { writeProgress, type SaveEvent } from './page-writer.ts'
import { RemoteError, type Client } from '../../src/protocol/client.ts'
import { read, save } from '../state/drafts.ts'
import { z } from 'zod'

const pending = z.object({
  revision: z.number().int().nonnegative(),
  entries: pageEntries,
  prior: pageEntries.optional(),
})
const same = (a: PageEntries, b: PageEntries) => JSON.stringify(a) === JSON.stringify(b)

// A tab may close a panel or reload before the response to its last edit.
// Remember only the unacknowledged local change and its exact predecessor.
// Another reader's data and a different revision can never be replayed.
export function pageJournal(client: Client, scope: string, address: PageAddress) {
  const key = scope + '.page.' + address.artifactId + '.' + address.version
  const readPending = () => pending.safeParse(read(sessionStorage, key, null)).data
  const forget = (entries: PageEntries) => {
    const entry = readPending()
    if (entry && same(entry.entries, entries)) save(sessionStorage, key, null)
  }
  async function open(signal: AbortSignal): Promise<PageProgress> {
    const remote = await client.pageProgress(address, undefined, signal)
    signal.throwIfAborted()
    const draft = readPending()
    const revision = remote.revision
    const carry = remote.carry
    if (carry?.compatible && !draft) {
      const { from, revision } = carry
      try {
        return await client.pageProgress(address, { choice: 'resume', from, revision }, signal)
      } catch (e) {
        if (!(e instanceof RemoteError) || e.code !== 'page_conflict') throw e
        // Another tab may have opened the new edition first. Only adopt a
        // committed result, never retry a stale source automatically.
        const current = await client.pageProgress(address, undefined, signal)
        if (current.revision > 0) return current
        throw e
      }
    }
    if (!draft) return remote
    if (same(draft.entries, remote.entries)) {
      forget(draft.entries)
      return remote
    }
    const follows = draft.prior && revision === draft.revision + 1 && same(draft.prior, remote.entries)
    if (revision !== draft.revision && !follows) {
      forget(draft.entries)
      throw new Error(tr('另一处已更新进度，未覆盖新内容。重新打开可查看。'))
    }
    const result = await client.pageProgress(address, { revision, entries: draft.entries })
    forget(result.entries)
    return result
  }
  function connect(revision: number, listener: (e: SaveEvent) => void) {
    let closed = false
    const emit = (e: SaveEvent) => {
      if (e.type === 'saving') save(sessionStorage, key, e.draft)
      if (e.type === 'failed' && e.conflict) save(sessionStorage, key, null)
      if (e.type === 'saved') forget(e.result.entries)
      if (!closed) listener(e)
    }
    const pair = new MessageChannel()
    let worker: Worker | undefined
    try {
      worker = new Worker(new URL('./save.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (e) => emit(e.data)
      worker.onerror = () =>
        emit({ type: 'failed', conflict: false, reason: tr('进度保存中断，请重新打开。') })
      worker.postMessage({ address, revision }, [pair.port1])
    } catch {
      worker?.terminate()
      worker = undefined
      const write = writeProgress(client, address, revision, emit)
      pair.port1.onmessage = (e) => void write(e.data)
    }
    return {
      port: pair.port2,
      close: () => {
        closed = true
        // Allow a final in-flight keepalive request to leave the window.
        setTimeout(() => {
          worker?.terminate()
          pair.port1.close()
        }, 1200)
      },
    }
  }
  return { open, connect }
}
