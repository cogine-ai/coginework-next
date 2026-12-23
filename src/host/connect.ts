import { randomBytes, randomInt } from 'node:crypto'
import {
  adminAction,
  claim,
  type ConnectView,
  type RouteCheck,
  type Device,
  type Invitation,
  type PairStatus,
} from '../protocol/connect.ts'
import { Store, key, digest, type Actor } from './store.ts'
import { check } from './errors.ts'
import { mayAnswer, sameOperation } from '../protocol/decisions.ts'
import type { Extension, Request } from '../protocol/views.ts'

const ticketLife = 5 * 60000
const sessionLife = 90 * 86400000
const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const columns = 'id,label,state,code as "check",access,expires,created'
export const token = () => randomBytes(32).toString('hex')
const normalize = (s: string) => s.replace(/[\s-]/g, '').toUpperCase()

function withApprovals(db: Store, device: Device): Device {
  if (device.access !== 'control' || device.state !== 'active') return device
  const current = db.get('deviceApprovals', device.id)
  if (!current || current.generation !== db.identity.generation) return device
  return { ...device, approvals: current.scopes, approvalRevision: current.revision }
}

// A rendered request, an old HTTP actor or a cached notification is not a
// capability. Resolve the active device and current grants in the transaction
// that consumes the request. All non-connector approvals stay host-only.
export function approveRequest(db: Store, actor: Actor, request: Request): string {
  if (actor.access === 'owner') return '主机'
  const id = actor.device?.id
  const denied = '需要主机所有者确认或为这台设备授权该操作。'
  check(
    actor.origin === 'connect' &&
      actor.access === 'control' &&
      id &&
      actor.subject === 'device-' + id &&
      !request.handoff &&
      !request.forwarded &&
      !request.windowRevision &&
      request.decision?.kind === 'connector',
    'forbidden',
    denied,
    403,
  )
  const row = db.sql
    .prepare(
      `SELECT ${columns} FROM devices WHERE id=? AND state='active' AND access='control'
  AND generation=? AND expires>? AND (SELECT paused FROM connect_state WHERE id=1)=0`,
    )
    .get(id, db.identity.generation, Date.now()) as Device | undefined
  check(
    row && mayAnswer({ access: 'control', device: withApprovals(db, row) }, request),
    'forbidden',
    denied,
    403,
  )
  return row.label
}

export class Connect {
  readonly db: Store
  address?: string
  relay?: true
  private checking?: { id: string; arrived: boolean }
  revision: number
  constructor(db: Store, address?: string) {
    this.db = db
    this.revision = db.cursor
    this.address = address
    db.sql.exec(`
      CREATE TABLE IF NOT EXISTS connect_state (id INTEGER PRIMARY KEY,paused INTEGER NOT NULL) STRICT;
      INSERT OR IGNORE INTO connect_state VALUES (1,0);
      CREATE TABLE IF NOT EXISTS invite (hash TEXT PRIMARY KEY,access TEXT NOT NULL,expires INTEGER NOT NULL,generation INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,install TEXT UNIQUE NOT NULL,invitation TEXT NOT NULL,label TEXT NOT NULL,
        state TEXT NOT NULL,access TEXT NOT NULL,code TEXT NOT NULL,
        expires INTEGER NOT NULL,created INTEGER NOT NULL,generation INTEGER NOT NULL
      ) STRICT;
    `)
  }
  get paused() {
    return (
      !this.address ||
      this.db.sql.prepare('SELECT paused FROM connect_state WHERE id=1').get()?.paused === 1
    )
  }
  list(): ConnectView {
    const devices = this.db.sql
      .prepare(
        `SELECT ${columns} FROM devices WHERE state!='revoked' AND expires>? AND generation=? ORDER BY created DESC`,
      )
      .all(Date.now(), this.db.identity.generation) as Omit<Device, 'approvals'>[]
    return {
      address: this.address,
      paused: this.paused,
      devices: devices.map((d) => withApprovals(this.db, d)),
      ...(this.relay ? { relay: true as const } : {}),
    }
  }
  /** Only a hit on this process's paired listener confirms the configured URL.
   * A proxy login page or another workspace returning 200 does not prove it. */
  noteCheck(header: string | string[] | undefined) {
    if (this.checking && header === this.checking.id) this.checking.arrived = true
  }
  async checkRoute(): Promise<RouteCheck> {
    const address = this.address
    check(address, 'connect_off', '请先设置远程入口')
    check(!this.checking, 'busy', '主机正在检查入口')
    const start = performance.now()
    const probe = (this.checking = { id: token(), arrived: false })
    let ok = false
    try {
      const response = await fetch(address + '/api/pair', {
        headers: { 'x-coginework-check': probe.id },
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      })
      await response.body?.cancel()
      ok = response.ok && probe.arrived && this.address === address
    } catch {
      /* Timeouts and failed TLS checks are normal reasons to run this test. */
    } finally {
      this.checking = undefined
    }
    return { address, ok, elapsedMs: Math.round(performance.now() - start) }
  }
  invite(access: Device['access']): Invitation {
    check(this.address && !this.paused, 'connect_off', '请先启用远程入口')
    const code = Array.from({ length: 12 }, () => alphabet[randomInt(alphabet.length)]).join('')
    const now = Date.now()
    const expires = now + ticketLife
    this.db.write(() => {
      this.db.sql.prepare('DELETE FROM invite WHERE expires<=?').run(now)
      this.db.sql
        .prepare('INSERT INTO invite VALUES(?,?,?,?)')
        .run(digest(code), access, expires, this.db.identity.generation)
    })
    return { url: this.address + '/#pair=' + code, code, expires }
  }
  claim(input: unknown) {
    check(!this.paused, 'connect_off', '远程访问已暂停', 423)
    const { code, label, installation } = claim.parse(input)
    const db = this.db
    const invitation = digest(normalize(code)),
      install = digest(installation)
    const now = Date.now()
    const paired = db.write(() => {
      const old = db.sql
        .prepare(
          `SELECT ${columns} FROM devices WHERE install=? AND invitation=? AND generation=? AND state!='revoked' AND expires>?`,
        )
        .get(install, invitation, db.identity.generation, now) as Device | undefined
      if (old) return old
      // Conditional consumption and installation registration are one transaction.
      const ticket = db.sql
        .prepare(
          'DELETE FROM invite WHERE hash=? AND expires>? AND generation=? RETURNING access,expires',
        )
        .get(invitation, now, db.identity.generation)
      check(ticket, 'bad_invitation', '邀请已使用、失效或过期，请重新扫码', 410)
      db.sql
        .prepare("DELETE FROM devices WHERE install=? AND (state='revoked' OR expires<=?)")
        .run(install, now)
      check(
        !db.sql.prepare('SELECT id FROM devices WHERE install=?').get(install),
        'already_paired',
        '此安装已有配对申请',
      )
      const device: Device = {
        id: key(),
        label,
        state: 'pending',
        access: ticket.access === 'view' ? 'view' : 'control',
        created: now,
        expires: now + ticketLife,
        check: String(randomInt(100000, 1000000)),
      }
      db.sql
        .prepare('INSERT INTO devices VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(
          device.id,
          install,
          invitation,
          label,
          device.state,
          device.access,
          device.check,
          device.expires,
          now,
          db.identity.generation,
        )
      return device
    })
    this.revision = db.cursor
    return paired
  }
  status(installation?: string): PairStatus {
    if (this.paused) return { state: 'paused' }
    if (!installation) return { state: 'required' }
    const row = this.db.sql
      .prepare(`SELECT ${columns} FROM devices WHERE install=? AND generation=?`)
      .get(digest(installation), this.db.identity.generation) as
      (Omit<Device, 'state'> & { state: Device['state'] | 'revoked' }) | undefined
    if (!row || row.state === 'revoked') return { state: 'revoked' }
    if (row.expires <= Date.now()) return { state: 'expired' }
    return { state: row.state, device: withApprovals(this.db, { ...row, state: row.state }) }
  }
  /** An approval can land just before or just after the next read. Compare and
   * attach synchronously, then wait for this installation's state only. */
  async waitStatus(
    installation: string | undefined,
    known: string | null,
    signal: AbortSignal,
  ): Promise<PairStatus | undefined> {
    const status = this.status(installation)
    if (
      !installation ||
      status.state !== known ||
      (status.state !== 'pending' && status.state !== 'paused')
    )
      return status
    if (
      status.state === 'paused' &&
      !this.db.sql
        .prepare(
          "SELECT 1 FROM devices WHERE install=? AND generation=? AND expires>? AND state!='revoked'",
        )
        .get(digest(installation), this.db.identity.generation, Date.now())
    )
      return status
    if (signal.aborted) return
    // Return before the client's network timeout and never wait past ticket expiry.
    const max = 18000
    const timeout = status.state === 'pending' ? Math.min(max, status.device.expires - Date.now()) : max
    return new Promise((resolve) => {
      const finish = (result?: PairStatus) => {
        off()
        clearTimeout(timer)
        signal.removeEventListener('abort', abandon)
        resolve(result)
      }
      const abandon = () => finish()
      const off = this.db.subscribe((event) => {
        if (event.type !== 'changed' || event.taskId) return
        const next = this.status(installation)
        if (next.state !== known) finish(next)
      })
      const timer = setTimeout(() => finish(this.status(installation)), timeout)
      signal.addEventListener('abort', abandon, { once: true })
    })
  }
  authorize(installation?: string): Actor | undefined {
    const s = this.status(installation)
    if (s.state === 'active')
      return {
        subject: 'device-' + s.device.id,
        access: s.device.access,
        origin: 'connect',
        device: {
          id: s.device.id,
          label: s.device.label,
          ...(s.device.approvals ? { approvals: s.device.approvals } : {}),
        },
      }
  }
  manage(raw: unknown, extensions: Extension[] = []): Invitation | ConnectView {
    const action = adminAction.parse(raw)
    if (action.kind === 'invite') return this.invite(action.access)
    const db = this.db
    db.write(() => {
      if (action.kind === 'pause') {
        db.sql.prepare('UPDATE connect_state SET paused=? WHERE id=1').run(Number(action.paused))
        if (action.paused)
          db.sql.exec("DELETE FROM invite; UPDATE devices SET state='revoked' WHERE state='pending';")
      } else if (action.kind === 'approve') {
        check(!this.paused, 'connect_off', '远程入口已暂停')
        const result = db.sql
          .prepare(
            `UPDATE devices SET state='active',access=?,expires=? WHERE id=? AND state='pending'
          AND generation=? AND expires>? AND (access='control' OR ?='view')`,
          )
          .run(
            action.access,
            Date.now() + sessionLife,
            action.deviceId,
            db.identity.generation,
            Date.now(),
            action.access,
          )
        check(result.changes, 'denied', '申请无效、范围不符或已处理')
      } else {
        // A pending rejection must never turn into a revocation because another
        // owner window approved the request. Compare inside this write transaction.
        if (action.expected) {
          const current = db.sql
            .prepare(
              'SELECT 1 FROM devices WHERE id=? AND generation=? AND label=? AND state=? AND expires>?',
            )
            .get(
              action.deviceId,
              db.identity.generation,
              action.expected.label,
              action.expected.state,
              Date.now(),
            )
          check(current, 'device_changed', '设备状态或名称已变化，请重新核对', 409)
        }
        if (action.kind === 'approvals') {
          const id = action.deviceId
          const device = db.sql.prepare('SELECT access FROM devices WHERE id=?').get(id)
          check(
            device?.access === 'control',
            'wrong_device',
            '仅可为已配对的控制设备设置操作权限。',
            409,
          )
          const old = db.get('deviceApprovals', id)
          check(
            (old?.revision ?? 0) === action.revision,
            'device_changed',
            '设备权限已变化，请重新核对。',
            409,
          )
          for (const [index, grant] of action.scopes.entries()) {
            const server = extensions.find(
              (e) =>
                e.source === 'mcp' &&
                e.available &&
                e.id === grant.server &&
                e.version === grant.version,
            )
            check(
              server?.approvalTools?.includes(grant.tool) &&
                (!server.temporary || server.temporary.active) &&
                !action.scopes.slice(0, index).some((g) => sameOperation(g, grant)),
              'unknown_action',
              '连接器或工具已变化，请重新核对。',
              409,
            )
          }
          db.put('deviceApprovals', {
            id,
            revision: action.revision + 1,
            generation: db.identity.generation,
            scopes: action.scopes,
          })
        } else if (action.kind === 'rename')
          db.sql.prepare('UPDATE devices SET label=? WHERE id=?').run(action.label, action.deviceId)
        else {
          db.remove('deviceApprovals', action.deviceId)
          db.sql
            .prepare("UPDATE devices SET state='revoked' WHERE id=? AND generation=?")
            .run(action.deviceId, db.identity.generation)
        }
      }
    })
    this.revision = db.cursor
    return this.list()
  }
}
