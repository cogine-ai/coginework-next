import { randomId, type Command } from '../../src/protocol/envelope.ts'
import type { Home, Resource } from '../../src/protocol/views.ts'

export type Draft = {
  originalId?: string
  review?: boolean
  shared?: string[]
  pastes?: import('./paste.ts').Paste[]
  required?: import('../../src/protocol/delivery.ts').Target
  text: string
  files: Resource[]
  roots: string[]
  methodId?: string
  methodRevision?: number
  skill?: { id: string; version: string }
  model: string
  think: boolean
}
export type Outgoing = { cmd: Command; draft: Draft; time: number }
export const emptyDraft = (model: string): Draft => ({
  text: '',
  files: [],
  roots: [],
  model,
  think: false,
})
export function scope(home: Home) {
  return ['cw', home.hostId, home.spaceId, home.generation, home.clientId].join('.')
}
export function draftId(home: Home, agentId: string, taskId?: string) {
  return scope(home) + '.draft.' + agentId + '.' + (taskId ?? 'new')
}

export function read<T>(store: Storage, key: string, fallback: T) {
  try {
    const raw = store.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}
export function save(store: Storage, key: string, value: unknown) {
  try {
    if (value == null) store.removeItem(key)
    else store.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}
export function isBlank(draft: Draft) {
  return (
    !draft.review &&
    !draft.required &&
    !draft.text &&
    !draft.files.length &&
    !draft.pastes?.length &&
    !draft.methodId &&
    !draft.skill &&
    !draft.roots.length
  )
}
export function drafts(local: Storage, tab: Storage, id: string, initial: string) {
  // A new tab copies a snapshot. A reload reads only this tab's most recent edit.
  const owner = read(tab, 'cw.tab', randomId())
  save(tab, 'cw.tab', owner)
  const backup = () => read<{ owner: string; draft: Draft } | null>(local, id, null)
  const current = () => read(tab, id, backup()?.draft ?? emptyDraft(initial))
  function update(draft: Draft) {
    const ok = save(tab, id, draft)
    if (!ok && draft.pastes?.length) return false
    if (!isBlank(draft)) save(local, id, { owner, draft })
    else if (backup()?.owner === owner) save(local, id, null)
    return ok
  }
  // One local item per command avoids replacing a concurrent tab's send. Session
  // storage is the fallback for restricted browsers and pre-upgrade drafts.
  const prefix = id + '.pending.'
  function pending() {
    const byId = new Map(
      read<Outgoing[]>(tab, id + '.pending', []).map((out) => [out.cmd.commandId, out]),
    )
    try {
      for (let i = 0; i < local.length; i++) {
        const key = local.key(i)
        if (!key?.startsWith(prefix)) continue
        const out = read<Outgoing | null>(local, key, null)
        if (out?.cmd?.commandId && out.draft && key === prefix + out.cmd.commandId)
          byId.set(out.cmd.commandId, out)
      }
    } catch {}
    return Array.from(byId.values()).sort((a, b) => a.time - b.time)
  }
  function reserve(out: Outgoing) {
    if (save(local, prefix + out.cmd.commandId, out)) return true
    return save(tab, id + '.pending', [...read<Outgoing[]>(tab, id + '.pending', []), out])
  }
  function settle(key: string) {
    save(local, prefix + key, null)
    const tabQueue = read<Outgoing[]>(tab, id + '.pending', [])
    if (tabQueue.length)
      save(
        tab,
        id + '.pending',
        tabQueue.filter((out) => out.cmd.commandId !== key),
      )
  }
  return { current, update, pending, reserve, settle }
}
