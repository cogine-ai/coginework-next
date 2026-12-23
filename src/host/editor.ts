import { isAbsolute } from 'node:path'
import type { TurnProgress, EditorSession, EditorSessions } from '../protocol/delegation.ts'
import type { Request } from '../protocol/views.ts'
import type { Api } from './api.ts'
import { digest, key, type Store } from './store.ts'
import { check } from './errors.ts'

export function editorSession(db: Store, origin: string, id: string) {
  const record = db.get('editorSessions', id)
  check(record && record.origin === origin, 'missing_session', '此客户端找不到该会话', 404)
  return record
}

export function openEditor(db: Store, origin: string, cwd: string, id?: string): EditorSession {
  check(isAbsolute(cwd) && !cwd.includes('\u0000'), 'bad_cwd', '编辑器需要提供绝对目录', 400)
  if (id) {
    const entry = editorSession(db, origin, id)
    check(entry.cwd === cwd, 'different_folder', '请在会话所属目录打开')
    return entry
  }
  // Opening a tab is neither a user prompt nor permission to open an actual directory.
  return db.write(() =>
    db.put('editorSessions', { id: key(), origin, cwd, created: Date.now() }, origin),
  )
}

export function listEditors(
  db: Store,
  origin: string,
  cwd?: string,
  before = Number.MAX_SAFE_INTEGER,
): EditorSessions {
  const rows = db.rows(
    'editorSessions',
    'AND parent=? AND seq<? ' +
      (cwd ? "AND json_extract(body,'$.cwd')=? " : '') +
      'ORDER BY seq DESC LIMIT 51',
    origin,
    before,
    ...(cwd ? [cwd] : []),
  )
  return {
    sessions: rows.slice(0, 50).map(({ value }) => {
      const task = value.taskId ? db.get('tasks', value.taskId) : undefined
      return {
        sessionId: value.id,
        cwd: value.cwd,
        title: task?.title,
        updatedAt: new Date(task?.updated ?? value.created).toISOString(),
      }
    }),
    nextCursor: rows.length > 50 ? String(rows[49]!.seq) : undefined,
  }
}

export function sharedRequest(request: Request): Request {
  if (request.kind === 'question') return request
  return {
    ...request,
    verification: undefined,
    translations: undefined,
    detail: '请在主机工作台查看详情并确认。',
    options: [],
    answer: undefined,
  }
}

function readProgress(api: Api, taskId: string, turnId: string): TurnProgress {
  const t = api.work.db.require('turns', turnId)
  check(t.taskId === taskId, 'missing', '消息不属于这个任务', 404)
  const { id, status, attempt, steps, requests, verified, error, usage } = t
  const live = api.runtime.live.get(taskId)
  const reply =
    live?.turnId === id && live.attempt === attempt && (status === 'running' || status === 'waiting')
      ? live.text || t.reply
      : t.reply
  const turn = {
    id,
    status,
    attempt,
    steps,
    requests: requests.map(sharedRequest),
    actions: t.actions,
    outcome: t.outcome,
    verified,
    error,
    usage,
    reply,
  }
  return { turn, token: digest(JSON.stringify(turn)) }
}

// One outstanding request per prompt. No periodic transcript reads while a
// model, a user, or a tool is thinking. Read and subscribe on the same JS turn.
export async function progress(
  api: Api,
  taskId: string,
  turnId: string,
  token: string | undefined,
  signal: AbortSignal,
) {
  const snapshot = readProgress(api, taskId, turnId)
  if (!token || snapshot.token !== token || signal.aborted) return snapshot
  await new Promise<void>((resolve) => {
    const off = api.work.db.subscribe((event) => {
      if (event.type === 'live' && event.turnId === turnId) finish()
      if (event.type === 'changed' && (!event.taskId || event.taskId === taskId)) finish()
    })
    const timer = setTimeout(finish, 12000)
    function finish() {
      off()
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    signal.addEventListener('abort', finish, { once: true })
  })
  return signal.aborted ? snapshot : readProgress(api, taskId, turnId)
}
