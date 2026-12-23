import { opendir } from 'node:fs/promises'
import type { Directory } from '../../protocol/client.ts'
import type { Store } from '../store.ts'
import { permitted, scoped } from './resources.ts'

const normalize = (s: string) => s.normalize('NFC').toLowerCase()

/** An interactive file-name lookup. Read no file contents until a user picks
 * one. Limit traversal, release handles on cancellation, and flag omissions. */
export async function findFiles(
  db: Store,
  roots: string[],
  text: string,
  signal: AbortSignal,
): Promise<Directory> {
  const pending = Array.from(new Set(roots), (id) => ({ root: db.require('roots', id), folder: '' }))
  const files: Directory['files'] = []
  const query = normalize(text)
  // The picker shows only a few lines. Use the full directory browser for
  // exhaustive navigation of a large project or an unresponsive volume.
  const deadline = performance.now() + 500
  let visited = 0,
    more = false
  for (let i = 0; i < pending.length; i++) {
    const { root, folder } = pending[i]!
    if (signal.aborted || performance.now() > deadline) {
      more = true
      break
    }
    try {
      const dir = await opendir(scoped(root, folder))
      for await (const entry of dir) {
        if (signal.aborted || ++visited > 6000 || performance.now() > deadline)
          return { files, more: true }
        if (!permitted(entry.name)) continue
        const path = folder ? folder + '/' + entry.name : entry.name
        if (entry.isDirectory()) {
          if (query && path.split('/').length <= 8) pending.push({ root, folder: path })
          else more = true
          continue
        }
        if (!entry.isFile() || !normalize(path).includes(query)) continue
        files.push({ name: entry.name, rootId: root.id, path, folder: false })
        if (files.length >= 60) return { files, more: true }
      }
    } catch {
      more = true
    }
  }
  return { files, more }
}
