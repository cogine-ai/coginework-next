import type { ActionOf } from '../protocol/commands.ts'
import type { FollowUp, Observation, Outcome, Task, Turn } from '../protocol/views.ts'
import { check } from './errors.ts'
import { digest, stable, type Store } from './store.ts'

// Only replay the identity fields of an already executed read. Do not
// persist arbitrary payloads, credentials, write arguments or model text.
type Identity = Record<string, string | number>
export type ReadSpec = { id: string; contract: string; parameters: string; identity?: Identity }
export type FollowUpRecord = FollowUp & {
  taskId: string
  read?: ReadSpec
  retryOnResume?: boolean
  lastNotice?: string
}
export function readSpec(id: string, contract: string, args: Record<string, unknown>): ReadSpec {
  const spec: ReadSpec = { id, contract, parameters: digest(stable(args)) }
  const pairs = Object.entries(args)
  if (
    pairs.length <= 4 &&
    pairs.every(
      ([k, v]) =>
        /^(?:(?:order|ticket|object|booking|job|sheet|item|task|record|document|project|reservation|file|request|event|card|case|device|ref|user|resource)[_-]?)?(?:id|number|code|ref)$/i.test(
          k,
        ) &&
        ((typeof v === 'number' && Number.isSafeInteger(v)) ||
          (typeof v === 'string' && /^[\p{L}\p{N}._:/-]{1,100}$/u.test(v))),
    )
  )
    spec.identity = args as Identity
  return spec
}
const active = "AND state NOT IN ('done','dismissed')"
export function saveFollowUp(db: Store, r: FollowUpRecord) {
  r.updated = Date.now()
  r.revision++
  if (r.state === 'dismissed' || r.state === 'done') {
    delete r.retryOnResume
    delete r.read
    r.canQuery = false
  }
  db.put('followUps', r, r.taskId, r.state)
  return r
}
function project({ taskId, read, retryOnResume, lastNotice, ...view }: FollowUpRecord): FollowUp {
  return view
}
export function followUps(db: Store, taskId: string) {
  const open = db.list('followUps', active + ' AND parent=? ORDER BY seq DESC', taskId)
  const history = db.list(
    'followUps',
    "AND parent=? AND state IN ('dismissed','done') ORDER BY touched DESC LIMIT 8",
    taskId,
  )
  return [...open, ...history].map(project)
}
const label = (identity?: Identity) => Object.values(identity ?? {}).join(' · ')
const identityOf = (server: string, tool: string, parameters: string) =>
  digest(stable([server, tool, parameters]))
function terminal(r: FollowUpRecord) {
  return r.state === 'dismissed' || r.state === 'done'
}
export function observedRead(
  db: Store,
  t: Turn,
  source: Observation | { server: string; tool: string; unavailable: 'offline' },
  read: ReadSpec,
  needed: boolean,
) {
  if (('origin' in source && read.parameters !== source.origin?.parameters) || t.status === 'stopping')
    return
  if (needed && !source.unavailable) db.put('readSpecs', read, t.id)
  const { server, tool } = source
  const subject = identityOf(server, tool, read.parameters)
  const id = digest(stable([t.taskId, subject]))
  const previous = db.get('followUps', id)
  if (!source.unavailable) {
    if (
      previous &&
      !terminal(previous) &&
      previous.state !== 'paused' &&
      previous.read?.contract === read.contract &&
      !source.limited &&
      !source.more &&
      source.content !== 'empty' &&
      source.content !== 'reference'
    ) {
      saveFollowUp(db, {
        ...previous,
        state: 'done',
        message: '已在对话中查回原单。',
        proof: source.resource,
      })
    }
    return
  }
  if (
    previous &&
    (previous.state === 'paused' || (previous.state === 'dismissed' && previous.turnId === t.id))
  )
    return
  const target = label(read.identity) || tool
  const same = previous && !terminal(previous) ? previous : undefined
  if (
    same?.state === 'waiting' &&
    same.reason === source.unavailable &&
    same.read?.contract === read.contract
  )
    return
  saveFollowUp(db, {
    id,
    server,
    tool,
    subject,
    target,
    taskId: t.taskId,
    turnId: same?.turnId ?? t.id,
    read,
    canQuery: !!read.identity,
    revision: previous?.revision ?? 0,
    reason: source.unavailable,
    state: 'waiting',
    created: same?.created ?? Date.now(),
    updated: Date.now(),
    lastEvent: previous?.lastEvent,
    lastNotice: same?.lastNotice,
    message: source.unavailable === 'connection' ? '请重新连接后查原单。' : '服务离线，恢复后查原单。',
  })
}

// Attach a recovery action to the existing effect. Its receipt, not this
// card, remains authoritative for delivery and for preventing resubmission.
export function recordPendingEffects(db: Store, t: Turn) {
  if (
    t.followUp &&
    t.status === 'done' &&
    !t.correction &&
    (!t.review || t.review.status === 'passed')
  ) {
    const r = db.get('followUps', t.followUp)
    if (
      r?.taskId === t.taskId &&
      !r.effectId &&
      r.state === 'ready' &&
      r.proof &&
      (t.inlineText?.includes(r.proof.id) ||
        t.steps.some((s) => s.status === 'done' && s.reading?.resource.id === r.proof?.id))
    ) {
      saveFollowUp(db, { ...r, state: 'done', message: '已将查回的原单交给后续工作。' })
    }
  }
  for (const e of db.list('effects', "AND parent=? AND state IN ('unknown','queued')", t.id)) {
    if (e.taskId !== t.taskId || !e.name.includes('/') || e.name.startsWith('window/')) continue
    const server = e.name.split('/')[0]!
    const p = e.expected
    if (!p && !e.reconnect && !(e.state === 'queued' && e.lookupSource)) continue
    const id = digest(stable(['effect', e.id]))
    if (db.get('followUps', id)) continue
    const from = p
      ? t.sources?.findLast(
          (s) =>
            s.server === server &&
            s.tool === p.tool &&
            s.version === p.version &&
            s.origin?.parameters === p.parameters &&
            e.checkedSources?.includes(s.id),
        )
      : t.sources?.find((s) => s.server === server && s.id === e.lookupSource)
    const spec = from ? db.get('readSpecs', from.id) : undefined
    const tool = p?.tool ?? from?.tool ?? e.name.slice(server.length + 1)
    const target = label(spec?.identity) || e.target || tool
    const subject = identityOf(server, tool, spec?.parameters ?? e.id)
    const readId = digest(stable([t.taskId, subject]))
    const prior = db.get('followUps', readId)
    if (prior && prior.turnId === t.id && !terminal(prior)) db.remove('followUps', readId)
    saveFollowUp(db, {
      id,
      turnId: t.id,
      taskId: t.taskId,
      server,
      tool,
      subject,
      target,
      revision: 0,
      read: spec,
      reason: e.reconnect ? 'connection' : 'receipt',
      state: 'waiting',
      created: Date.now(),
      updated: Date.now(),
      effectId: e.id,
      canQuery: !!spec?.identity,
      message: e.reconnect ? '需重新连接，原操作没有确定回执。' : '核对原操作的当前进度，不重新提交。',
    })
  }
  for (const spec of db.list('readSpecs', 'AND parent=?', t.id)) db.remove('readSpecs', spec.id)
}
export function includeFollowUps(db: Store, t: Task, outcome: Outcome) {
  const rows = db.list('followUps', active + ' AND parent=? ORDER BY seq', t.id)
  for (const r of rows) {
    if (r.effectId) {
      const effect = db.get('effects', r.effectId)
      if (!effect || !['queued', 'unknown', 'issued'].includes(effect.state)) {
        saveFollowUp(db, {
          ...r,
          state: 'done',
          message: effect?.state === 'confirmed' ? '已核对完成。' : '已停止等待原操作。',
        })
      }
      continue
    }
    const detail = [
      r.server,
      r.target,
      r.state === 'paused'
        ? '已暂停等待'
        : r.state === 'checking' || r.state === 'scheduled'
          ? '正在查原单'
          : r.message,
    ].join(' · ')
    outcome.remaining.push({ kind: 'followup', detail, reference: r.id })
    if (outcome.state === 'delivered' || outcome.state === 'replied') outcome.state = 'partial'
  }
}
export function followUpContext(db: Store, t: Turn) {
  const open = db.list(
    'followUps',
    active + " AND parent=? AND state<>'paused' ORDER BY touched DESC LIMIT 40",
    t.taskId,
  )
  if (!open.length) return ''
  const input = t.text.toLowerCase()
  const relevant =
    /(?:继续|恢复|重新连接|沿用|重查|查回|原单|上次|上轮|待办|接着|resume|reconnect|continue|retry)/i.test(
      input,
    )
  let used = 0
  const items = []
  for (const r of open) {
    if (!relevant && !input.includes(r.target.toLowerCase()) && !input.includes(r.server.toLowerCase()))
      continue
    const data = {
      server: r.server,
      read: r.tool,
      target: r.target,
      state: r.state,
      reason: r.reason,
      proof: r.state === 'ready' ? r.proof?.id : undefined,
      requirement: db.get('turns', r.turnId)?.text.slice(0, 360),
    }
    const bytes = Buffer.byteLength(JSON.stringify(data)) + 1
    if (used + bytes > 3600 || items.length >= 8) break
    items.push(data)
    used += bytes
  }
  return !items.length
    ? ''
    : '当前任务的未办事项，仅为核对线索。只处理用户本次要求。若有 proof，表示已查回的原单 ID，直接用该原件，不再查询。否则先查原单。勿重投或自动提交。\n' +
        JSON.stringify(items) +
        '\n当前要求\n'
}

export function updateFollowUp(
  db: Store,
  task: Task,
  a: ActionOf<'followup.update' | 'followup.event'>,
) {
  const r = db.require('followUps', a.id)
  check(r.taskId === task.id, 'wrong_task', '请检查原任务。')
  if (a.kind === 'followup.event') {
    if (
      terminal(r) ||
      a.server !== r.server ||
      r.subject !== a.subject ||
      a.version <= (r.lastEvent ?? 0) ||
      !r.canQuery ||
      (a.type === 'connector.online' && r.reason === 'receipt')
    )
      return
    r.lastEvent = a.version
    return queueRead(db, r)
  }
  check(!terminal(r) && r.revision === a.revision, 'changed_wait', '待办已更新，请重新核对。')
  switch (a.operation) {
    case 'pause':
      check(r.state !== 'paused', 'paused', '已暂停。')
      if (r.state === 'scheduled' || r.state === 'checking') r.retryOnResume = true
      r.state = 'paused'
      break
    case 'resume':
      check(r.state === 'paused', 'not_paused', '请确认待办仍在暂停。')
      r.state = r.retryOnResume ? 'scheduled' : r.proof ? 'ready' : 'waiting'
      delete r.retryOnResume
      break
    case 'dismiss':
      r.state = 'dismissed'
      r.message = r.effectId ? '已放弃自动查单，原操作仍需核对。' : '已放弃等待。'
      break
    case 'finish':
      check(!r.effectId && r.state === 'ready' && r.proof, 'needs_check', '请核对原操作后再结束。')
      r.state = 'done'
      r.message = '已接受查回的资料。'
      break
    case 'check':
      check(
        r.canQuery && ['waiting', 'ready'].includes(r.state),
        'query_disabled',
        '请先恢复等待或核对查询条件。',
      )
      r.state = 'scheduled'
      break
    case 'continue':
      check(!r.effectId && r.state === 'ready' && r.proof, 'needs_check', '请先核对原单。')
      return r
  }
  return saveFollowUp(db, r)
}
function queueRead(db: Store, r: FollowUpRecord) {
  if (r.state === 'paused' || r.state === 'checking') r.retryOnResume = true
  else r.state = 'scheduled'
  return saveFollowUp(db, r)
}
export function connectorAvailable(db: Store, server: string) {
  for (const r of db.list('followUps', active + " AND json_extract(body,'$.server')=?", server)) {
    const task = db.get('tasks', r.taskId)
    if (
      !task ||
      task.archived ||
      !r.canQuery ||
      r.reason === 'receipt' ||
      r.state === 'ready' ||
      r.state === 'checking' ||
      r.state === 'scheduled'
    )
      continue
    db.write(
      () => queueRead(db, r),
      () => r.taskId,
    )
  }
}
