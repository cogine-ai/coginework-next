// Both the installed app and its worker need this small per-installation inbox.
// Keep File objects in IndexedDB. No contents, filenames or pairing data in the URL.
export type Shared = {
  id: string
  created: number
  text: string
  files: { name: string; size: number; data: ArrayBuffer }[]
}
type Inbox = { scope: string; items: Shared[] }
const maxAge = 48 * 60 * 60 * 1000
const size = (files: { size: number }[]) => files.reduce((n, f) => n + f.size, 0)
const storeName = 'incoming'
function transaction<T>(change: (box: Inbox) => T, write = true): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('cw-device-shares', 1)
    req.onupgradeneeded = () => req.result.createObjectStore(storeName)
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result
      const tx = db.transaction(storeName, write ? 'readwrite' : 'readonly')
      const store = tx.objectStore(storeName)
      const query = store.get('inbox')
      let result: T
      query.onsuccess = () => {
        try {
          const box: Inbox = query.result ?? { scope: '', items: [] }
          box.items = box.items.filter((item) => Date.now() - item.created <= maxAge)
          result = change(box)
          if (write) store.put(box, 'inbox')
        } catch (error) {
          tx.abort()
          reject(error)
        }
      }
      tx.oncomplete = () => {
        db.close()
        resolve(result)
      }
      tx.onabort = () => {
        db.close()
        reject(tx.error ?? Error('设备无法保存分享'))
      }
    }
  })
}

export const bindInbox = (key: string) =>
  transaction((box) => {
    if (box.scope !== key) {
      box.items = []
      box.scope = key
    }
  })
export const pendingShares = (key: string) =>
  transaction((box) => (box.scope === key ? box.items : []), false)
export async function acceptShare(text: string, files: Shared['files']) {
  if (!files.length && !text) return 'empty'
  if (text.length > 60000 || files.length > 12 || size(files) > 30 * 1024 * 1024) return 'large'
  return transaction((box) => {
    if (!box.scope) return 'inactive'
    if (
      box.items.length >= 8 ||
      size([...files, ...box.items.flatMap((s) => s.files)]) > 96 * 1024 * 1024
    )
      return 'full'
    const id = crypto.randomUUID()
    box.items.push({ id, created: Date.now(), text, files })
    return id
  })
}

// Reserve the item only during the final synchronous draft update. Uploads
// before this point are content-addressed and can safely be retried.
export const takeShare = (key: string, id: string, apply?: (item: Shared) => void) =>
  transaction((box) => {
    const item = box.items.find((s) => s.id === id)
    if (!item || box.scope !== key) throw Error('这份分享已处理、过期或不属于当前工作台。')
    apply?.(item)
    box.items = box.items.filter((s) => s !== item)
  })
