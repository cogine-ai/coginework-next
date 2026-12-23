import { randomId } from '../../src/protocol/envelope.ts'
import { read, save } from './drafts.ts'

// Text and annotations have independent save receipts. An earlier reply must
// never remove a replacement draft written while the user is elsewhere.
export type SaveTarget = 'version' | 'copy'
export type Stored<T> = { id: string; value: T; pending?: SaveTarget }
export type NoteDraft = { anchor: string; text: string }
export function editionDrafts(storage: Storage, scope: string, artifactId: string, version: number) {
  const prefix = scope + '.edition.' + artifactId + '.'
  function slot<T>(name: string) {
    const key = prefix + version + '.' + name
    const get = () => read<Stored<T> | null>(storage, key, null)
    return {
      get,
      record(value: T) {
        const draft = { id: randomId(), value }
        const saved = save(storage, key, draft)
        // A storage quota error must not make reopening show an old change.
        if (!saved) save(storage, key, null)
        return { draft, saved }
      },
      pending(id: string, target?: SaveTarget) {
        const stored = get()
        return !!stored && stored.id === id && save(storage, key, { ...stored, pending: target })
      },
      clear(id: string) {
        if (get()?.id === id) save(storage, key, null)
      },
    }
  }
  return {
    body: slot<string>('body'),
    note: slot<NoteDraft>('note'),
    other() {
      let other = 0
      try {
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i)
          if (key?.startsWith(prefix)) {
            const v = Number(key.slice(prefix.length).split('.')[0])
            if (v !== version && Number.isSafeInteger(v)) other = Math.max(other, v)
          }
        }
      } catch {}
      return other || undefined
    },
  }
}
