import { createHash, randomUUID } from 'node:crypto'
import type { Store, Actor } from './store.ts'
import type { Job } from './work.ts'
import type { Turn } from '../protocol/views.ts'
import type { Diagnostics, Finding, Milestone, Source, Stage } from '../protocol/diagnostics.ts'
import { check } from './errors.ts'

export const ref = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 12)
export function origin(actor: Actor): Source {
  const type = actor.origin?.split(':')[0]
  if (type === 'goal' || type === 'schedule' || type === 'mcp' || type === 'acp') return type
  return type === 'telegram' || type === 'feishu' ? 'channel' : type === 'connect' ? 'remote' : 'local'
}
// Third-party tool names can encode user-defined identifiers. Name built-ins only.
const builtins = new Set([
  'delegate_research',
  'research_page',
  'check_delivery',
  'compare_states',
  'compare_lists',
  'calculate',
  'find_methods',
  'try_page',
  'respond_notes',
  'inspect_window',
  'act_on_window',
  'handoff_window',
  'write_document',
  'summarize_table',
  'analyze_table',
  'select_rows',
  'fill_pdf',
  'read_material',
  'ask_user',
  'workspace_files',
  'search_workspace',
  'recall',
  'report_progress',
  'create_cut',
  'replace_clip',
  'create_poster',
  'replace_photo',
  'remember_preference',
  'record_decisions',
  'run_skill',
  'more_tools',
  'save_method',
  'find_assistants',
  'save_assistant',
  'plan_once',
  'plan_recurring',
  'load_plugin',
  'read_skill',
  'find_skills',
  'mcp_catalog',
  'mcp_call',
  'mcp_read_many',
  'edit_document',
  'use_document',
])
export const toolName = (name: string) => (builtins.has(name) ? name : 'extension')

type Address = Pick<Turn, 'id' | 'attempt' | 'revision'>
export type DatedEvent = Stage & { id: string }
export function record(db: Store, turn: Address, event: Milestone, at = Date.now()) {
  const id = randomUUID()
  db.put(
    'stages',
    { id, attempt: turn.attempt, revision: turn.revision, at, ...event },
    turn.id,
    event.kind,
    at,
  )
}

// Keep the provider stream off the transactional hot path. Cache two host
// observations per active job, then save at the next existing state change.
// A hard crash can leave these two timings unknown. Never infer them from a retry.
const active = new WeakMap<Store, Map<string, Stage[]>>()
export function observe(db: Store, job: Job, event: Extract<Milestone, { kind: 'joined' | 'text' }>) {
  let runs = active.get(db)
  if (!runs) {
    runs = new Map()
    active.set(db, runs)
  }
  const events = runs.get(job.turnId) ?? []
  if (
    events.some(
      (s) =>
        s.kind === event.kind &&
        s.attempt === job.attempt &&
        (s.kind !== 'joined' || event.kind !== 'joined' || s.resumed === event.resumed),
    )
  )
    return
  events.push({ ...event, at: Date.now(), attempt: job.attempt })
  runs.set(job.turnId, events)
}
export function checkpoint(db: Store, turn: Turn) {
  const stream = active.get(db)
  const observations = stream?.get(turn.id)
  if (!observations) return
  for (const event of observations) {
    if (event.attempt !== turn.attempt) continue
    const id = [
      turn.id,
      turn.attempt,
      event.kind,
      event.kind === 'joined' && event.resumed ? 'resume' : 'first',
    ].join('/')
    if (!db.get('stages', id)) db.put('stages', { ...event, id }, turn.id, event.kind, event.at)
  }
  // Drop the in-memory samples only after this SQLite transaction commits.
  // A rollback needs the same first-response time, not the successful retry time.
  return () => {
    if (stream!.get(turn.id) === observations) stream!.delete(turn.id)
  }
}

const limit = 200
const gap = (start?: number, end?: number) =>
  start === undefined || end === undefined || end < start ? undefined : end - start
const decisionActions = new Set([
  'request.respond',
  'request.prepare',
  'method.try',
  'original.commit',
  'original.commitGroup',
  'original.accept',
  'original.refresh',
  'target.dismiss',
  'effect.resolve',
  'artifact.undo',
])
// Compute these on demand from the same journal. Never put arguments, error
// fingerprints, filenames or contents in the exported diagnostic record.
function milestones(turn: Turn, latest: Finding[], started?: number) {
  const steps = new Map(turn.steps.map((s) => [ref(s.id), s]))
  let first: number | undefined
  let repeat: { at: number; request: string; reason: string } | undefined
  let repeatedFailures = 0,
    repeatedWaitMs = 0,
    decisions = 0
  for (const e of latest) {
    if (e.kind === 'command' && decisionActions.has(e.action)) decisions++
    if (e.kind === 'waiting' || e.kind === 'command' || e.kind === 'applied' || e.kind === 'joined')
      repeat = undefined
    if (e.kind === 'output') {
      first ??= e.at
      repeat = undefined
    }
    if (e.kind !== 'step') continue
    const step = steps.get(e.reference)
    if (e.state === 'done') {
      if (step?.reading || step?.lookup?.hits?.length || step?.name === 'record_decisions')
        first ??= e.at
      repeat = undefined
    }
    if (e.state !== 'error') continue
    const f = step?.failure
    if (f && f.count >= 2 && repeat && repeat.request === f.request && repeat.reason === f.reason) {
      repeatedFailures++
      repeatedWaitMs += e.at - repeat.at
    }
    repeat = f ? { at: e.at, request: f.request, reason: f.reason } : undefined
  }
  return { firstEvidenceMs: gap(started, first), repeatedFailures, repeatedWaitMs, decisions }
}

export function diagnostics(db: Store, taskId: string, turnId: string): Diagnostics {
  const turn = db.require('turns', turnId)
  check(turn.taskId === taskId, 'wrong_task', '消息不属于当前任务', 404)
  const measured = Date.now()
  let limited = false
  function bounded<T>(values: T[]) {
    if (values.length > limit) limited = true
    return values.slice(0, limit)
  }
  const rows = bounded(db.list('stages', 'AND parent=? ORDER BY seq DESC LIMIT ?', turnId, limit + 1))
  const events: Finding[] = rows.reverse().map(({ id: _, ...entry }) => entry)
  for (const entry of active.get(db)?.get(turn.id) ?? []) {
    if (
      entry.attempt === turn.attempt &&
      !events.some(
        (e) =>
          e.kind === entry.kind &&
          e.attempt === turn.attempt &&
          (e.kind !== 'joined' || entry.kind !== 'joined' || e.resumed === entry.resumed),
      )
    )
      events.push(entry)
  }
  const source = turn.legacy
    ? 'import'
    : db.get('plans', turnId)?.source
      ? 'history'
      : rows.length
        ? 'live'
        : 'untracked'
  if (source !== 'import' && source !== 'history') {
    const external = bounded(
      db.rows(
        'effects',
        "AND parent=? AND json_extract(body,'$.signature') IS NOT NULL ORDER BY seq DESC LIMIT ?",
        turnId,
        limit + 1,
      ),
    )
    for (const { value } of external) {
      events.push({
        at: value.updated ?? value.created,
        kind: 'effect',
        reference: ref(value.id),
        state: value.state,
        attempt: value.attempt,
        revision: value.revision,
      })
    }
    for (const item of bounded(
      db.list(
        'outgoing',
        "AND json_extract(body,'$.turnId')=? ORDER BY seq DESC LIMIT ?",
        turnId,
        limit + 1,
      ),
    )) {
      events.push({
        kind: 'delivery',
        item: item.kind,
        state: item.state,
        sends: item.attempts,
        manual: !!item.confirmedByOwner,
        version: item.file?.version,
        at: item.updated,
        attempt: item.runAttempt,
      })
    }
    // Index lookup by exact turn, never a search by title or filename. Avoid
    // serializing every historical edition just to find the current one's status.
    const originals = bounded(
      db.sql
        .prepare(
          `SELECT o.artifact,o.version,json_extract(i.body,'$.kind') AS tag, e.value AS edition
      FROM cw_origins o JOIN items i ON i.bucket='artifacts' AND i.id=o.artifact
      JOIN json_each(i.body,'$.editions') e ON json_extract(e.value,'$.version')=o.version
      WHERE o.turn=? AND i.parent=? ORDER BY i.seq DESC,o.version DESC LIMIT ?`,
        )
        .all(turnId, taskId, limit + 1),
    )
    const editionKeys = new Map<string, { attempt?: number; revision?: number }>()
    for (const row of originals) {
      const { created, attempt, revision } = JSON.parse(String(row.edition)) as {
        created: number
        attempt?: number
        revision?: number
      }
      const tag = [
        'office',
        'video',
        'markdown',
        'text',
        'workbook',
        'image',
        'design',
        'cut',
      ].includes(String(row.tag))
        ? String(row.tag)
        : 'file'
      const version = Number(row.version)
      editionKeys.set(row.artifact + '/' + version, { attempt, revision })
      events.push({
        kind: 'output',
        tag,
        version,
        at: created,
        attempt,
        revision,
        reference: ref(String(row.artifact)),
      })
    }
    if (originals.length) {
      const ids = JSON.stringify([...new Set(originals.map((r) => r.artifact))])
      for (const item of bounded(
        db.list(
          'publications',
          'AND parent IN (SELECT value FROM json_each(?)) ORDER BY seq DESC LIMIT ?',
          ids,
          limit + 1,
        ),
      )) {
        const address = editionKeys.get(item.artifactId + '/' + item.version)
        if (address)
          events.push({
            kind: 'copy',
            reference: ref(item.artifactId),
            state: item.state,
            at: item.created,
            version: item.version,
            ...address,
          })
      }
    }
  }
  events.sort((a, b) => a.at - b.at)
  const latest = events.filter((e) => e.attempt === turn.attempt)
  const started = latest.find((e) => e.kind === 'start')?.at
  const firstAction = latest.find(
    (e) =>
      e.kind === 'step' &&
      e.state === 'done' &&
      !['mcp_catalog', 'find_skills', 'load_plugin', 'ask_user', 'more_tools'].includes(e.tool),
  )?.at
  const firstText = latest.find((e) => e.kind === 'text' && e.via !== 'recovered')?.at
  const queued = latest.find((e) => e.kind === 'received' && e.queued)
  const inFlight = turn.status === 'running' || turn.status === 'waiting' || turn.status === 'stopping'
  return {
    version: 1,
    taskId,
    turnId,
    source,
    status: turn.status,
    attempt: turn.attempt,
    revision: turn.revision,
    required: turn.required,
    correction: turn.correction?.state,
    pending: turn.status === 'waiting' ? turn.requests.filter((r) => !r.answer).length : 0,
    started,
    queueMs: gap(queued?.at, started ?? (turn.status === 'queued' ? measured : undefined)),
    firstTextMs: gap(started, firstText),
    firstActionMs: gap(started, firstAction),
    ...(started !== undefined && !limited && source === 'live'
      ? milestones(turn, latest, started)
      : {}),
    elapsedMs: gap(started, turn.finished ?? (inFlight ? measured : undefined)),
    events: events.slice(-limit),
    limited: limited || events.length > limit,
    measured,
  }
}
