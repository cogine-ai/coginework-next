import { origin, record } from './diagnostics.ts'
import { ensureOrigins } from './files/origins.ts'
import { ensureIndex } from './search.ts'
import type { ChannelRoute, Outgoing, ReplyWatch } from './channels.ts'
import { activityIndex, activityPredicate } from './activity.ts'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import {
  commandSchema,
  type Action,
  type Address,
  type Acceptance,
  type Receipt,
} from '../protocol/commands.ts'
import type {
  Agent,
  Artifact,
  Method,
  Pulse,
  Publication,
  Resource,
  Root,
  Schedule,
  Task,
  Turn,
} from '../protocol/views.ts'
import { WorkError, check } from './errors.ts'

export type Actor = {
  subject: string
  access: 'owner' | 'control' | 'view'
  origin?: string
  device?: Pick<import('../protocol/connect.ts').Device, 'id' | 'label' | 'approvals'>
}
export const localOwner: Actor = { subject: 'owner', access: 'owner' }
export type Identity = Address & { hostId: string }
export type Plan = {
  methodCandidates?: { id: string; revision: number; label: string }[]
  namedMethod?: boolean
  id: string
  instructions: string
  method?: Method
  agentRevision: number
  authorized: boolean
  reader?: boolean
  windowId?: string
  channel?: { id: string; revision: number; reference?: string }
  source?: { taskId: string; turnId: string; attempt: number }
  retryOf?: number
}
export type Effect = {
  scope?: string
  group?: string
  target?: string
  inferred?: boolean
  lookupSource?: string
  programSignature?: string
  checkedSources?: string[]
  received?: boolean
  reconnect?: boolean
  readback?: import('../protocol/views.ts').ActionReceipt['readback']
  expected?: {
    intent?: string
    identity?: { key: string; hash: string }
    connection: string
    tool: string
    parameters: string
    version: string
    fields: { field: string; hash: string; label: string }[]
  }
  manual?: boolean
  attempt?: number
  revision?: number
  updated?: number
  id: string
  turnId: string
  taskId?: string
  signature?: string
  state: import('../protocol/views.ts').ActionReceipt['state']
  name: string
  args: string
  result?: string
  created: number
}
export type Records = {
  outputTargets: { id: string; turnId: string; target: import('../protocol/views.ts').ExpectedFile }
  editTargets: {
    id: string
    turnId: string
    sourceId: string
    detail?: string
    translations?: import('../protocol/views.ts').Remaining['translations']
    receipt?: import('../protocol/views.ts').OriginalReceipt
  }
  deviceApprovals: {
    id: string
    revision: number
    generation: number
    scopes: import('../protocol/decisions.ts').OperationGrant[]
  }
  installMoves: { id: string; dev: number; ino: number; birth: number }
  followUps: import('./follow-ups.ts').FollowUpRecord
  readSpecs: import('./follow-ups.ts').ReadSpec
  workspaces: import('./files/intervals.ts').Baseline
  guides: { id: string; text: string }
  references: import('../protocol/references.ts').Reference
  snapshots: import('../protocol/references.ts').Snapshot
  stages: import('./diagnostics.ts').DatedEvent
  runs: import('../protocol/usage.ts').Run
  editorSessions: import('../protocol/delegation.ts').EditorSession
  importReceipts: {
    id: string
    fingerprint: string
    result: import('../protocol/import.ts').ImportPreview
  }
  imports: {
    id: string
    source: string
    space: string
    agent: string
    originalId: string
    media?: { basis: string; slots: (string | null)[] }
    kind: 'agent' | 'task' | 'method' | 'schedule'
    digest: string
  }
  profiles: import('../protocol/views.ts').ProfileChange
  preferences: import('../protocol/views.ts').MemoryChange
  agents: Agent
  tasks: Task
  turns: Turn
  plans: Plan
  branches: { id: string; taskId: string; turnId: string; attempt: number }
  examples: { id: string; sample: import('../protocol/method-guide.ts').Example }
  observations: import('./observations.ts').Observation
  coaching: import('../protocol/learning.ts').LessonEvidence & { id: string; time: number }
  methods: Method
  versions: Method
  schedules: Schedule
  artifacts: Artifact
  resources: Resource
  links: { id: string; resourceId: string }
  roots: Root
  publications: Publication
  effects: Effect
  channelRoutes: ChannelRoute
  replyWatches: ReplyWatch
  outgoing: Outgoing
  chatLinks: { id: string; taskId: string }
  incoming: {
    id: string
    fingerprint: string
    taskId: string
    turnId: string
    chat: string
    topic?: number | string
    message: number | string
    routeId?: string
    delivery: 'linked' | 'pending' | 'sending' | 'sent' | 'unknown' | 'declined'
    remoteId?: number | string
  }
}
type Bucket = keyof Records
type Listener = (pulse: Pulse) => void
export const key = () => randomUUID()
export const digest = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
export const stable = (obj: unknown): string =>
  JSON.stringify(obj, (_k, v: unknown) =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  )

const schema = `
CREATE TABLE IF NOT EXISTS workspace (singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  host TEXT NOT NULL,space TEXT NOT NULL,generation INTEGER NOT NULL,cursor INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS items (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,bucket TEXT NOT NULL,id TEXT NOT NULL,parent TEXT NOT NULL,
  state TEXT NOT NULL,touched INTEGER NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),UNIQUE(bucket,id)
) STRICT;
CREATE INDEX IF NOT EXISTS by_parent ON items(bucket,parent,seq);
CREATE INDEX IF NOT EXISTS by_state ON items(bucket,state,seq);
CREATE INDEX IF NOT EXISTS pending ON items(bucket,parent,state,seq);
CREATE INDEX IF NOT EXISTS recent ON items(bucket,touched DESC,seq DESC);
CREATE INDEX IF NOT EXISTS by_recent_artifact ON items(bucket,parent,touched DESC,seq DESC) WHERE bucket='artifacts';
CREATE INDEX IF NOT EXISTS delivery_turn ON items(json_extract(body,'$.turnId'),seq DESC) WHERE bucket='outgoing';
CREATE INDEX IF NOT EXISTS task_family ON items(json_extract(body,'$.parent.id'),json_extract(body,'$.parent.mode')) WHERE bucket='tasks';
CREATE INDEX IF NOT EXISTS ${activityIndex} ON items(touched,seq) WHERE ${activityPredicate};
DROP INDEX IF EXISTS task_activity;
DROP INDEX IF EXISTS task_activity_v2;
DROP INDEX IF EXISTS task_activity_v3;
CREATE INDEX IF NOT EXISTS agent_task_order ON items(parent,json_extract(body,'$.archived'),json_extract(body,'$.pinned') DESC,touched DESC,seq DESC) WHERE bucket='tasks';
CREATE INDEX IF NOT EXISTS task_order ON items(json_extract(body,'$.archived'),json_extract(body,'$.pinned') DESC,touched DESC,seq DESC) WHERE bucket='tasks';
CREATE TABLE IF NOT EXISTS page_progress (
  reader TEXT NOT NULL,artifact TEXT NOT NULL,edition INTEGER NOT NULL,
  revision INTEGER NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),
  PRIMARY KEY(reader,artifact,edition)
) STRICT;
CREATE TABLE IF NOT EXISTS receipts (
  scope TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,response TEXT NOT NULL,stored INTEGER NOT NULL
) STRICT;
PRAGMA user_version = 1;
`

/** A separate SQLite connection holds only the OS lock. Crashes release it without a stale PID check. */
export function lockWorkspace(root: string) {
  const lock = new DatabaseSync(join(root, 'owner.sqlite'))
  try {
    lock.exec('PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
    return lock
  } catch (error) {
    lock.close()
    if ((error as { errcode?: number }).errcode === 5)
      throw new WorkError('busy', '已有主机打开此工作空间')
    throw error
  }
}

/** Rows are indexed by parent and lifecycle, never one JSON transcript per task.
 * Mutations are synchronous and cannot straddle model, file, or network awaits. */
export class Store {
  readonly root: string
  private readonly lock: DatabaseSync
  readonly sql: DatabaseSync
  readonly identity: Identity
  private listeners = new Set<Listener>()
  private watermark: number
  private closed = false

  constructor(root: string) {
    this.root = resolve(root)
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    this.lock = lockWorkspace(this.root)
    let db: DatabaseSync | undefined
    try {
      db = this.sql = new DatabaseSync(join(this.root, 'work.sqlite'))
      check(
        db.prepare('PRAGMA user_version').get()?.user_version === 0 ||
          db.prepare('PRAGMA user_version').get()?.user_version === 1,
        'future_schema',
        '该空间来自更新的应用，请升级后打开',
      )
      db.exec(
        'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000',
      )
      db.exec(schema)
      ensureIndex(db)
      ensureOrigins(db)
      db.prepare('INSERT OR IGNORE INTO workspace VALUES(1,?,?,1,0)').run(key(), key())
      const row = db.prepare('SELECT * FROM workspace WHERE singleton=1').get()!
      this.identity = Object.freeze({
        hostId: String(row.host),
        spaceId: String(row.space),
        generation: Number(row.generation),
      })
      this.watermark = Number(row.cursor)
    } catch (error) {
      db?.close()
      this.lock.close()
      throw error
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.listeners.clear()
    try {
      this.sql.close()
    } finally {
      this.lock.close()
    }
  }
  get cursor() {
    return this.watermark
  }
  subscribe(listener: Listener) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  publish(pulse: Pulse) {
    for (const listener of this.listeners) {
      try {
        listener(pulse)
      } catch {
        this.listeners.delete(listener)
      }
    }
  }

  /** Publish exactly after COMMIT. Replaying a receipt doesn't change the cursor. */
  write<T>(perform: (commitCursor: number) => T, affected?: (result: T) => string | undefined): T {
    this.sql.exec('BEGIN IMMEDIATE')
    let value: T
    let changed = false
    let taskId: string | undefined
    try {
      const before = this.sql.prepare('SELECT total_changes() AS n').get()!.n
      // One change cursor per successful writing transaction. A rollback
      // also discards any cursor stamped on rows in this transaction.
      value = perform(this.watermark + 1)
      if (value instanceof Promise) throw new TypeError('asynchronous transaction')
      taskId = affected?.(value)
      changed = before !== this.sql.prepare('SELECT total_changes() AS n').get()!.n
      if (changed) this.sql.exec('UPDATE workspace SET cursor=cursor+1 WHERE singleton=1')
      this.sql.exec('COMMIT')
    } catch (error) {
      if (this.sql.isTransaction) this.sql.exec('ROLLBACK')
      throw error
    }
    if (changed) this.publish({ type: 'changed', cursor: ++this.watermark, taskId })
    return value
  }

  private receiptKey(actor: Actor, commandId: string) {
    const { hostId, spaceId, generation } = this.identity
    return digest(stable([hostId, spaceId, generation, actor.subject, commandId]))
  }
  readReceipt(actor: Actor, commandId: string) {
    return this.lookup(this.receiptKey(actor, commandId))
  }
  private identify(actor: Actor, raw: unknown) {
    check(actor.access !== 'view', 'read_only', '此连接只能查看', 403)
    const cmd = commandSchema.parse(raw)
    const { spaceId, generation } = this.identity
    check(
      cmd.spaceId === spaceId && cmd.generation === generation,
      'wrong_space',
      '工作空间已更改，请重新连接',
    )
    const scope = this.receiptKey(actor, cmd.commandId)
    return { scope, fingerprint: digest(stable(cmd)), action: cmd.action }
  }
  private lookup(scope: string, fingerprint?: string): Acceptance {
    const existing = this.sql
      .prepare('SELECT fingerprint,response FROM receipts WHERE scope=?')
      .get(scope)
    if (!existing) return { state: 'unknown' }
    check(
      fingerprint === undefined || existing.fingerprint === fingerprint,
      'command_conflict',
      '同一命令不能更换内容，请重新发送',
    )
    // JSON null is a durable refusal of a late original request. Successful commands
    // always store a Receipt object, even if the operation has no return fields.
    if (existing.response === 'null') return { state: 'withdrawn' }
    return { state: 'accepted', receipt: JSON.parse(String(existing.response)) as Receipt }
  }
  reconcile(actor: Actor, raw: unknown, withdraw = false): Acceptance {
    const { scope, fingerprint } = this.identify(actor, raw)
    if (!withdraw) return this.lookup(scope, fingerprint)
    return this.write(() => {
      const known = this.lookup(scope, fingerprint)
      if (known.state !== 'unknown') return known
      this.sql
        .prepare('INSERT INTO receipts VALUES(?,?,?,?)')
        .run(scope, fingerprint, 'null', Date.now())
      return { state: 'withdrawn' } as const
    })
  }
  dispatch(actor: Actor, raw: unknown, perform: (action: Action) => Receipt): Receipt {
    const { scope, fingerprint, action } = this.identify(actor, raw)
    return this.write(
      () => {
        const known = this.lookup(scope, fingerprint)
        if (known.state === 'accepted') return known.receipt
        check(known.state !== 'withdrawn', 'withdrawn', '原消息已恢复到草稿，不能重复送达。')
        const result = perform(action)
        if (result instanceof Promise) throw new TypeError('asynchronous command')
        if (result.turnId) {
          const turn = this.get('turns', result.turnId)
          if (turn && turn.taskId === result.taskId)
            record(this, turn, {
              kind: 'command',
              action: action.kind,
              reference: scope.slice(0, 12),
              via: origin(actor),
            })
        }
        this.sql
          .prepare('INSERT INTO receipts VALUES(?,?,?,?)')
          .run(scope, fingerprint, JSON.stringify(result), Date.now())
        return result
      },
      (result) => result.taskId,
    )
  }
  put<K extends Bucket>(bucket: K, row: Records[K], parent = '', state = '', touched = Date.now()) {
    check(this.sql.isTransaction, 'no_transaction', '必须在写入事务里修改记录')
    this.sql
      .prepare(
        `INSERT INTO items(bucket,id,parent,state,touched,body) VALUES(?,?,?,?,?,?)
    ON CONFLICT(bucket,id) DO UPDATE SET parent=excluded.parent,state=excluded.state,touched=excluded.touched,body=excluded.body`,
      )
      .run(bucket, row.id, parent, state, touched, JSON.stringify(row))
    return row
  }
  remove(bucket: Bucket, id: string) {
    check(this.sql.isTransaction, 'no_transaction', '必须在写入事务里修改记录')
    this.sql.prepare('DELETE FROM items WHERE bucket=? AND id=?').run(bucket, id)
  }
  get<K extends Bucket>(bucket: K, id: string): Records[K] | undefined {
    const item = this.sql.prepare('SELECT body FROM items WHERE bucket=? AND id=?').get(bucket, id)
    return item ? JSON.parse(String(item.body)) : undefined
  }
  require<K extends Bucket>(bucket: K, id: string): Records[K] {
    const row = this.get(bucket, id)
    check(row, 'not_found', '找不到这项内容，可能已被移除', 404)
    return row
  }
  /** Only constant SQL fragments from host modules are accepted here. Bind all values. */
  rows<K extends Bucket>(bucket: K, whereAndOrder = '', ...values: SQLInputValue[]) {
    return this.sql
      .prepare('SELECT seq,body FROM items WHERE bucket=? ' + whereAndOrder)
      .all(bucket, ...values)
      .map((row) => ({ seq: Number(row.seq), value: JSON.parse(String(row.body)) as Records[K] }))
  }
  list<K extends Bucket>(bucket: K, whereAndOrder = '', ...values: SQLInputValue[]) {
    return this.rows(bucket, whereAndOrder, ...values).map((row) => row.value)
  }
  task(row: Task) {
    return this.put('tasks', row, row.agentId, row.status, row.updated)
  }
  turn(row: Turn) {
    return this.put('turns', row, row.taskId, row.status, row.created)
  }
}
