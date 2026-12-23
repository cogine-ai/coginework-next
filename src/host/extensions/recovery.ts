import type { Work } from '../work.ts'
import { digest, key, stable } from '../store.ts'
import { check, WorkError } from '../errors.ts'
import { linkFile } from '../files/artifacts.ts'
import { stash } from '../files/resources.ts'
import { saveFollowUp, type FollowUpRecord } from '../follow-ups.ts'
import { recordReadback, queryKeys } from './checks.ts'
import { receiptsFor } from './effects.ts'
import type { ConnectorPool } from './mcp.ts'
import type { Observation } from '../../protocol/views.ts'

async function recheck(pool: ConnectorPool, r: FollowUpRecord, signal: AbortSignal) {
  const p = r.read
  check(
    p?.identity && p.parameters === digest(stable(p.identity)),
    'missing_identity',
    '无法还原原单查询，请手动核对。',
  )
  const entry = (await pool.list(r.server)).find((t) => t.name === r.tool && t.readOnly)
  check(entry, 'changed_tool', '原查询已停用或不再只读，未发送请求。')
  const binding = await pool.bind(r.server, r.tool, entry.version, JSON.stringify(p.identity), signal)
  // A new temporary lease may give the same read a new version. Compare
  // both the server definition and the live read contract before dispatch.
  check(
    binding.read && binding.contract === p.contract,
    'changed_tool',
    '连接器或原查询定义已变化，未发送请求。',
  )
  const connection = pool.identity(r.server)
  const keys = queryKeys(binding.args, pool.config(r.server))
  const { state, ...record } = await binding.read(binding.args)
  check(connection === pool.identity(r.server), 'changed_tool', '读取期间连接已更新，请核对。')
  if (!record.unavailable) {
    check(
      record.content !== 'empty' && !record.more && !record.limited,
      'incomplete_read',
      '查回的资料不完整，请打开原服务核对。',
    )
    let data: unknown
    try {
      data = JSON.parse(record.body.slice(record.jsonOffset ?? 0))
    } catch {
      /* Unstructured text is never proof of a checked write. */
    }
    if (data && typeof data === 'object') {
      for (const [name, v] of Object.entries(binding.args)) {
        if (Object.hasOwn(data, name))
          check(
            (data as Record<string, unknown>)[name] === v,
            'wrong_object',
            '查回的对象与原单不符，请手动核对。',
          )
      }
    }
  }
  return { record, version: entry.version, connection, keys }
}

// Event-driven, bounded, read-only. A service notification is a reason to
// check the source, never proof that a mutation succeeded. No periodic poll.
export function recoverLookups(work: Work, pool: ConnectorPool) {
  const { db } = work
  const active = new Map<string, { controller: AbortController; done: Promise<void> }>()
  let closed = false
  function finish(id: string, result?: Awaited<ReturnType<typeof recheck>>, message?: string) {
    db.write(
      (cursor) => {
        const r = db.get('followUps', id)
        if (r?.state !== 'checking') return
        const task = db.require('tasks', r.taskId)
        const turn = db.require('turns', r.turnId)
        const retry = r.retryOnResume
        delete r.retryOnResume
        if (retry && !task.archived) {
          // A newer record event arrived after this read started. Its payload
          // may already be obsolete, even on success. Consume just the newest
          // pending version on the next pass, without publishing this one.
          r.state = 'scheduled'
          r.message = '查验期间原单有变化，正在核对最新记录。'
        } else if (task.archived || closed) {
          r.state = 'waiting'
          r.message = '上次查验被中断，未重复发起。'
        } else if (!result || result.record.unavailable) {
          r.state = 'waiting'
          if (result?.record.unavailable === 'connection') r.reason = 'connection'
          r.message =
            message ??
            (r.reason === 'connection' ? '请重新连接后查原单。' : '原单仍未能查回，请等待服务恢复。')
        } else {
          const { body, ...facts } = result.record
          const resource = stash(db, '查回原单.txt', Buffer.from(body))
          db.put('resources', resource)
          linkFile(db, task.id, resource)
          const source: Observation = {
            id: key(),
            server: r.server,
            tool: r.tool,
            version: result.version,
            resource,
            captured: Date.now(),
            ...facts,
            origin: {
              attempt: turn.attempt,
              revision: turn.revision,
              connection: result.connection,
              keys: result.keys,
              parameters: r.read!.parameters,
            },
          }
          const previousProof = r.proof?.id
          r.proof = resource
          r.state = 'ready'
          r.message = '已查回原单。请核对结果，或继续上次工作。'
          if (r.effectId) {
            const effect = db.require('effects', r.effectId)
            if (
              effect.taskId !== task.id ||
              effect.turnId !== turn.id ||
              effect.manual ||
              !['unknown', 'queued'].includes(effect.state)
            )
              return
            // Keep the original checked inputs intact. Only update the proof
            // for this effect, even if a sibling task read the same object.
            const prior =
              effect.readback?.sourceId ??
              turn.sources?.findLast((s) => s.recovery && s.resource.id === previousProof)?.id
            const explanation = recordReadback(db, turn, source, body, r.effectId)
            const current = db.require('effects', r.effectId)
            if (current.state === 'confirmed') {
              r.state = 'done'
              r.message = '已查回原单，回执与预期结果相符。'
            } else if (current.state === 'queued') {
              r.state = 'waiting'
              r.message = '查回原单，仍未证实完成，不重复提交。'
            } else r.message = explanation ?? '已查回，原操作仍需手动核对。'
            // Keep the most recent background proof, never replace in-turn
            // observations that were actually supplied to the assistant.
            turn.sources = [
              ...(turn.sources ?? []).filter((s) => !s.recovery || s.id !== prior),
              { ...source, recovery: true },
            ]
            turn.actions = receiptsFor(db, turn)
            db.turn(turn)
          }
          const version = digest(stable([r.id, resource.hash, r.state === 'done']))
          if (version !== r.lastNotice && (r.state === 'ready' || r.state === 'done')) {
            task.followUpNotice = {
              version,
              cursor,
              title: r.state === 'done' ? '原单已核实' : r.effectId ? '原操作仍需核对' : '可以继续办理',
              detail: r.target + ' · ' + r.message,
              parts: { target: r.target, message: r.message },
            }
            r.lastNotice = version
          }
        }
        saveFollowUp(db, r)
        work.refreshFollowUp(task)
        return task.id
      },
      (task) => task,
    )
  }
  async function run(r: FollowUpRecord, signal: AbortSignal) {
    if (closed || signal.aborted) return
    const current = db.get('followUps', r.id)
    const task = db.get('tasks', r.taskId)
    if (!task || task.archived || task.active || current?.state !== 'scheduled') return
    db.write(
      () => {
        current.state = 'checking'
        saveFollowUp(db, current)
      },
      () => current.taskId,
    )
    try {
      const data = await recheck(pool, current, signal)
      finish(current.id, data)
    } catch (e) {
      finish(
        current.id,
        undefined,
        e instanceof WorkError ? e.message : '连接未恢复，请检查连接器后再查原单。',
      )
    }
  }
  function pump() {
    if (closed) return
    for (const [id, worker] of active) {
      const r = db.get('followUps', id)
      if (!r || (r.state !== 'checking' && r.state !== 'scheduled')) worker.controller.abort()
    }
    if (active.size >= 4) return
    const rows = db.list('followUps', "AND state='scheduled' ORDER BY touched,seq")
    for (const r of rows) {
      if (active.has(r.id)) continue
      const task = db.get('tasks', r.taskId)
      if (!task || task.active || task.archived) continue
      const controller = new AbortController()
      const done = Promise.resolve()
        .then(() => run(r, controller.signal))
        .catch(() => {
          if (!closed) console.error('无法保存续办结果，请重新核对。')
        })
        .finally(() => {
          active.delete(r.id)
          schedule()
        })
      active.set(r.id, { controller, done })
      if (active.size >= 4) break
    }
  }
  let pending = false
  function schedule() {
    if (pending || closed) return
    pending = true
    queueMicrotask(() => {
      pending = false
      pump()
    })
  }
  for (const r of db.list('followUps', "AND state='checking'")) {
    finish(r.id, undefined, '查验中断，请重新查回原单。')
  }
  const off = db.subscribe((p) => {
    if (p.type === 'changed') schedule()
  })
  schedule()
  return async () => {
    closed = true
    off()
    for (const a of active.values()) a.controller.abort()
    await Promise.allSettled([...active.values()].map((a) => a.done))
  }
}
