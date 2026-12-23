import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { Store, digest, stable, type Records } from '../store.ts'
import { defaultAgent } from '../agents.ts'
import { check } from '../errors.ts'
import { chatSchema, readTurns, type Chat } from './display.ts'
import { profile, readProfile, readSchedules, readMethods, type Scope } from './profile.ts'
import { backupResources, importResources, type Linked } from './attachments.ts'
import { Snapshot, disjoint, time, type Notice } from './source.ts'

export type ImportOptions = {
  from: string
  root: string
  source: string
  space: string
  agent?: string
  apply?: boolean
  withMemory?: boolean
}
type Origin = Records['imports']
type Entry = {
  origin: Origin
  insert: (db: Store, repair: boolean) => void
  turns: number
  partial: boolean
  assets?: Linked[]
}
function canFillMissing(old: Origin | undefined, next: Origin) {
  const a = old?.media,
    b = next.media
  return !!(
    a &&
    b &&
    a.basis === b.basis &&
    a.slots.length === b.slots.length &&
    a.slots.every((id, i) => !id || id === b.slots[i]) &&
    a.slots.some((id, i) => !id && b.slots[i])
  )
}
const identifier = z.string().trim().min(1).max(128)
const registry = z.object({ version: z.int().min(1).max(3).default(1), chats: z.array(z.unknown()) })
const buckets = { agent: 'agents', task: 'tasks', method: 'methods', schedule: 'schedules' } as const

function collectChats(scope: Scope, source: string) {
  const { folder, agent, identify, warn } = scope
  const raw = folder.json('chats.json')
  if (raw === undefined) return []
  const input = registry.safeParse(raw)
  check(input.success, 'format', '无法识别的 chats.json 版本或结构，请先用旧版导出')
  const byId = new Map<string, Chat>()
  for (const [index, row] of input.data.chats.entries()) {
    const chat = chatSchema.safeParse(row)
    if (!chat.success) {
      warn({ record: 'chats.json #' + (index + 1), reason: '缺少任务、会话或用户标识' })
      continue
    }
    check(!byId.has(chat.data.id), 'duplicate', '同一助手内有重复任务编号，请核对来源')
    byId.set(chat.data.id, chat.data)
  }
  function parent(c: Chat) {
    const direct = c.side_chat_parent_id
    if (!direct) return
    const visited = new Set([c.id])
    let p: string | null | undefined = direct
    while (p) {
      if (visited.has(p) || !byId.has(p)) {
        warn({ record: c.id, reason: '侧聊父任务不存在或循环，已解除关联' })
        return
      }
      visited.add(p)
      p = byId.get(p)?.side_chat_parent_id
    }
    return { id: identify('task', direct), mode: 'aside' as const }
  }
  const resolve = backupResources(folder)
  return Array.from(byId.values(), (c) => {
    const id = identify('task', c.id)
    const loaded = readTurns(folder, c, id, resolve)
    for (const reason of loaded.issues) warn({ record: c.id, reason })
    const created = time(c.created_at)
    const updated = time(c.last_submitted_at) || time(c.updated_at) || created
    const archive = Object.hasOwn(c, 'archived_at')
      ? c.archived_at
      : c.meta?.__coginework_archive_v2?.archived_at
    const task: Records['tasks'] = {
      id,
      agentId: identify('agent', agent),
      title: c.name.trim().slice(0, 128) || c.id.slice(0, 128),
      model: 'workbench',
      pinned: c.pinned,
      archived: !!archive,
      paused: false,
      status: 'idle',
      created,
      updated,
      roots: [],
      origin: 'import',
      parent: parent(c),
      legacy: {
        source,
        remoteId: c.id,
        sessionId: c.session_id,
        partial: !!loaded.issues.length,
        folders: c.meta?.runtime_context?.project_dirs?.map((d) => d.path) ?? [],
      },
    }
    const media = loaded.slots.length
      ? {
          slots: loaded.slots,
          basis: digest(
            stable([c, loaded.projections, loaded.issues.filter((s) => s !== '有附件需要重新关联')]),
          ),
        }
      : undefined
    return { task, turns: loaded.turns, assets: loaded.assets, media }
  })
}
function plan(options: ImportOptions) {
  disjoint(options.from, options.root)
  const source = identifier.parse(options.source),
    space = identifier.parse(options.space)
  const base = new Snapshot(options.from)
  const workspace = base.dir('workspaces') ?? base.dir('data', 'workspaces')
  const folders = workspace ? workspace.children().map((name) => workspace.dir(name)!) : [base]
  const entries: Entry[] = []
  const notices: Notice[] = []
  const imported = new Set<string>()
  for (const folder of folders) {
    if (
      workspace &&
      !['agent.json', 'chats.json', 'skill.json', 'jobs.json'].some((file) => folder.path(file))
    ) {
      notices.push({ record: basename(folder.root), reason: '未发现旧版助手数据，跳过目录' })
      continue
    }
    const agent = identifier.parse(
      profile(folder).id ??
        (workspace ? basename(folder.root) : (options.agent ?? basename(folder.root))),
    )
    if (options.agent && options.agent !== agent) continue
    check(!imported.has(agent), 'ambiguous_agent', '存在重复的助手身份，请检查工作空间')
    check(
      folder.path('agent.json') ||
        folder.path('chats.json') ||
        folder.path('skill.json') ||
        folder.path('jobs.json'),
      'empty_source',
      '未发现旧版助手数据',
    )
    imported.add(agent)
    const identify: Scope['identify'] = (kind, id) =>
      digest(stable(['cw:1', source, space, agent, kind, id]))
    const scope: Scope = {
      agent,
      folder,
      identify,
      warn: (n) => notices.push({ record: agent + '/' + n.record, reason: n.reason }),
    }
    function add(
      kind: Origin['kind'],
      originalId: string,
      content: unknown,
      insert: Entry['insert'],
      turns = 0,
      partial = false,
      media?: Origin['media'],
      assets?: Linked[],
    ) {
      const id = identify(kind, originalId)
      entries.push({
        origin: {
          id,
          source,
          space,
          agent,
          kind,
          originalId,
          media,
          digest: digest(stable(media ? [content, media] : content)),
        },
        assets,
        insert,
        turns,
        partial,
      })
    }
    const { owner, guide } = readProfile(scope, !!options.withMemory)
    owner.legacy = { source, space, agent, ...(guide ? { guideHash: digest(guide) } : {}) }
    add('agent', agent, owner, (db) => {
      db.put('agents', owner)
      if (guide) db.put('guides', { id: owner.id, text: guide })
    })
    for (const { task, turns, assets, media } of collectChats(scope, source)) {
      add(
        'task',
        task.legacy!.remoteId,
        { task, turns },
        (db, repair) => {
          const target = repair ? db.require('tasks', task.id) : task
          check(target.legacy, 'changed_task', '旧任务已经转换，不能自动修复')
          target.legacy.partial = task.legacy!.partial
          db.task(target)
          for (const turn of turns) db.turn(turn)
          importResources(db, turns, assets)
        },
        turns.length,
        task.legacy!.partial,
        media,
        assets,
      )
    }
    for (const { original, value: m } of readMethods(scope)) {
      add('method', original, m, (db) => {
        db.put('methods', m, m.agentId, m.enabled ? 'on' : 'off', 0)
        db.put('versions', { ...m, id: m.id + '_' + m.revision }, m.id, '', 0)
      })
    }
    for (const { original, value: job } of readSchedules(scope)) {
      add('schedule', original, job, (db) => db.put('schedules', job, job.agentId, 'off', 0))
    }
  }
  check(entries.length, 'missing_agent', '未找到指定助手')
  return { source, space, entries, notices }
}

// Read and verify the copy once. A connected owner may compare and apply
// this plan synchronously against the current writer, without opening a second one.
export function prepareCopy(options: ImportOptions) {
  const { source, space, entries, notices: issues } = plan(options)
  return (sql?: DatabaseSync, db?: Store) => {
    const notices = [...issues]
    const report = {
      mode: db ? ('applied' as const) : ('preview' as const),
      source,
      space,
      withMemory: !!options.withMemory,
      added: { agents: 0, tasks: 0, turns: 0, partialTasks: 0, methods: 0, pausedSchedules: 0 },
      attachments: { inputs: 0, outputs: 0, missing: 0, repairedTasks: 0, bytes: 0 },
      unchanged: 0,
      conflicts: 0,
      notices,
      mapping: [] as {
        agent: string
        kind: Origin['kind']
        original: string
        id: string
        action: 'insert' | 'unchanged' | 'conflict' | 'link'
      }[],
    }
    const inspect = sql?.prepare("SELECT body FROM items WHERE bucket='imports' AND id=?")
    const exists = sql?.prepare('SELECT 1 FROM items WHERE bucket=? AND id=?')
    for (const { origin, insert, turns, partial, assets } of entries) {
      const { id, kind, agent, originalId: original } = origin
      const raw = inspect?.get(id)?.body
      const previous = raw ? (JSON.parse(String(raw)) as Origin) : undefined
      const target = exists?.get(buckets[kind], id)
      const action =
        previous?.digest === origin.digest && target
          ? 'unchanged'
          : target && canFillMissing(previous, origin)
            ? 'link'
            : previous || target
              ? 'conflict'
              : 'insert'
      report.mapping.push({ agent, kind, original, id, action })
      if (action === 'conflict' || action === 'unchanged') {
        report[action === 'unchanged' ? 'unchanged' : 'conflicts']++
        if (action === 'conflict')
          notices.push({
            record: agent + '/' + original,
            reason: '来源变化或当前记录已删除，保留现状，未覆盖',
          })
        continue
      }
      const repair = action === 'link'
      const known = new Set(repair ? previous?.media?.slots : [])
      for (const file of assets ?? []) {
        if (known.has(file.ref.id)) continue
        report.attachments[file.input ? 'inputs' : 'outputs']++
        report.attachments.bytes += file.ref.size
      }
      report.attachments.missing += origin.media?.slots.filter((x) => !x).length ?? 0
      if (db) {
        insert(db, repair)
        db.put('imports', origin, agent, kind)
      }
      if (repair) {
        report.attachments.repairedTasks++
        continue
      }
      if (kind === 'agent') report.added.agents++
      else if (kind === 'method') report.added.methods++
      else if (kind === 'schedule') report.added.pausedSchedules++
      else {
        report.added.tasks++
        report.added.turns += turns
        if (partial) report.added.partialTasks++
      }
    }
    return report
  }
}
/** Offline CLI owns the same single-writer lock as a running host. */
export function importCopy(options: ImportOptions) {
  const merge = prepareCopy(options)
  if (!options.apply) {
    const file = join(options.root, 'work.sqlite')
    if (!existsSync(file)) return merge()
    const sql = new DatabaseSync(file, { readOnly: true })
    try {
      return merge(sql)
    } finally {
      sql.close()
    }
  }
  const db = new Store(options.root)
  try {
    return db.write(() => {
      if (!db.get('agents', 'default')) db.put('agents', defaultAgent())
      return merge(db.sql, db)
    })
  } finally {
    db.close()
  }
}
