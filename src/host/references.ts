import type { Actor, Store } from './store.ts'
import { digest, stable } from './store.ts'
import { check } from './errors.ts'
import { readPublicItem, type PublicReader } from './github-source.ts'
import { parseIssue, type Reference, type Snapshot } from '../protocol/references.ts'
import type { Command, ActionOf, Receipt } from '../protocol/commands.ts'
import { linkFile } from './files/artifacts.ts'
import { stash } from './files/resources.ts'

export function references(db: Store, taskId: string) {
  db.require('tasks', taskId)
  return db.list('references', 'AND parent=? ORDER BY touched DESC,seq DESC', taskId)
}

function current(db: Store, taskId: string, url: string) {
  const task = db.require('tasks', taskId)
  check(!task.archived && !task.legacy, 'archived', '请先恢复任务或从旧记录分叉')
  const id = digest(stable([taskId, url]))
  return { id, ref: db.get('references', id) }
}
function validate(db: Store, taskId: string, url: string, revision: number) {
  const item = current(db, taskId, url)
  check((item.ref?.revision ?? 0) === revision, 'source_changed', '来源关联已更新，请刷新后再核对。')
  check(
    item.ref || references(db, taskId).length < 24,
    'reference_limit',
    '单个任务最多关联 24 个不同事项。',
  )
  return item
}
function attach(db: Store, taskId: string, snapshot: Snapshot, id: string, prior?: Reference) {
  check(
    !prior || prior.latest.externalId === snapshot.externalId,
    'item_changed',
    '此链接的事项标识已变化，未覆盖上次核对结果。',
  )
  const history = prior ? [prior.latest, ...prior.history].slice(0, 12) : []
  const entry: Reference = {
    id,
    taskId,
    active: true,
    latest: snapshot,
    history,
    revision: (prior?.revision ?? 0) + 1,
  }
  linkFile(db, taskId, snapshot.resource)
  db.put('references', entry, taskId, 'active')
  return entry
}

// Only the first local submission auto-links an explicitly attached public
// snapshot. Reusing old files later cannot undo a deliberate unlink.
export function firstSources(db: Store, actor: Actor, taskId: string, files: string[]) {
  if (!files.length || actor.access !== 'owner') return
  for (const source of db.list(
    'snapshots',
    'AND id IN (SELECT value FROM json_each(?)) ORDER BY touched DESC,seq DESC',
    JSON.stringify(files),
  )) {
    const { id, ref } = current(db, taskId, source.item.url)
    if (!ref) attach(db, taskId, source, id)
  }
}
export function unlink(db: Store, a: ActionOf<'source.detach'>) {
  const row = db.require('references', a.id)
  const { ref } = current(db, a.taskId, row.latest.item.url)
  check(
    ref && row.id === ref.id && ref.active && ref.revision === a.revision,
    'source_changed',
    '关联已更新，请重新核对',
  )
  const revision = ref.revision + 1
  db.put('references', { ...ref, revision, active: false }, a.taskId, 'inactive')
  return { taskId: a.taskId, entityId: ref.id, revision }
}

export function publicSources(db: Store, reader: PublicReader = fetch) {
  const pending = new Map<string, { fingerprint: string; result: Promise<Receipt> }>()
  return async (actor: Actor, cmd: Command, recheck: () => void) => {
    check(actor.access === 'owner', 'forbidden', '请在主机上核对外部事项', 403)
    const a = cmd.action
    check(a.kind === 'source.read', 'bad_request', '请选择来源')
    const known = db.reconcile(actor, cmd)
    if (known.state === 'accepted') return known.receipt
    check(known.state !== 'withdrawn', 'withdrawn', '读取请求已撤销')
    const item = parseIssue(a.url)
    check(item, 'invalid_url', '请粘贴 github.com 上的 Issue 或 PR 完整链接。', 400)
    const { taskId, revision } = a
    if (taskId) validate(db, taskId, item.url, a.revision)
    else check(!a.revision, 'source_changed', '新任务不应携带旧版本')
    const scope = stable([actor.subject, cmd.commandId])
    const waiting = pending.get(scope)
    const fingerprint = digest(stable(cmd))
    if (waiting) {
      check(waiting.fingerprint === fingerprint, 'command_conflict', '同一请求不能换用不同的链接')
      return waiting.result
    }
    check(pending.size < 5, 'busy', '正在核对其他来源，请稍后再试')
    async function run() {
      const { text, ...captured } = await readPublicItem(reader, item!, AbortSignal.timeout(18000))
      recheck()
      return db.dispatch(actor, cmd, () => {
        const dest = taskId ? validate(db, taskId, captured.item.url, revision) : undefined
        const filename =
          captured.item.repository.replace('/', '-') +
          '-' +
          captured.item.kind +
          '-' +
          captured.item.number +
          '.md'
        const resource = stash(db, filename, Buffer.from(text))
        const row: Snapshot = { ...captured, id: resource.id, resource }
        db.put('resources', resource)
        db.put('snapshots', row)
        const link = dest && taskId ? attach(db, taskId, row, dest.id, dest.ref) : undefined
        return { taskId, entityId: row.id, revision: link?.revision }
      })
    }
    const result = run()
    pending.set(scope, { fingerprint, result })
    try {
      return await result
    } finally {
      pending.delete(scope)
    }
  }
}
