import { editorSession, listEditors, openEditor, progress, sharedRequest } from './editor.ts'
import { delegatedRequest, type DirectoryInfo } from '../protocol/delegation.ts'
import type { Task } from '../protocol/views.ts'
import type { Actor } from './store.ts'
import type { Api } from './api.ts'
import { taskPage } from './queries.ts'
import { preview } from './files/documents.ts'
import { check } from './errors.ts'

export function taskFor(owner: boolean, task: Task): Task {
  if (owner || !task.legacy) return task
  const { source, remoteId, partial } = task.legacy
  return { ...task, legacy: { source, remoteId, partial, folders: [] } }
}

export function currentItem(api: Api, owner: boolean, taskId: string, before?: number) {
  const item = api.work.item(taskId, before)
  const live = api.runtime.live.get(taskId)
  const turn =
    live &&
    item.turns.find(
      (t) => t.id === live.turnId && live.attempt === t.attempt && t.id === item.task.active,
    )
  if (turn && live?.text) turn.reply = live.text
  return { ...item, task: taskFor(owner, item.task) }
}

// The stdio launcher is trusted local code. Its caller receives only the task
// verbs below. A named launcher is a namespace, not an OS security boundary.
export async function delegated(api: Api, raw: unknown, signal: AbortSignal) {
  const { scope, call } = delegatedRequest.parse(raw)
  const { work } = api
  const db = work.db
  const origin = scope.via + ':' + scope.client
  const actor: Actor = {
    access: 'control',
    origin,
    subject: 'external:' + origin + (scope.workspace ? ':workspace' : ''),
  }
  function requireTask(taskId: string) {
    const task = db.get('tasks', taskId)
    check(task && (scope.workspace || task.origin === origin), 'missing', '未找到此任务', 404)
  }
  switch (call.op) {
    case 'session':
    case 'sessions':
      check(scope.via === 'acp' && !scope.workspace, 'forbidden', '需要独立的编辑器连接', 403)
      return call.op === 'session'
        ? openEditor(db, origin, call.cwd, call.sessionId)
        : listEditors(db, origin, call.cwd, call.before)
    case 'progress':
      requireTask(call.taskId)
      return progress(api, call.taskId, call.turnId, call.token, signal)
    case 'home':
      return {
        spaceId: db.identity.spaceId,
        generation: db.identity.generation,
        agents: db
          .list('agents', 'ORDER BY seq')
          .filter((a) => !a.archived)
          .map(({ id, name }) => ({ id, name })),
        models: work.catalog.list,
        preferred: work.catalog.preferred,
      } satisfies DirectoryInfo
    case 'list': {
      const page = taskPage(
        db,
        call.q,
        call.archived,
        60,
        call.offset,
        undefined,
        scope.workspace ? undefined : origin,
      )
      return { ...page, tasks: page.tasks.map((t) => taskFor(false, t)) }
    }
    case 'item': {
      requireTask(call.taskId)
      const page = currentItem(api, false, call.taskId, call.before)
      for (const turn of page.turns) turn.requests = turn.requests.map(sharedRequest)
      return page
    }
    case 'receipt':
      return db.readReceipt(actor, call.requestId)
    case 'preview': {
      requireTask(call.taskId)
      const artifact = db.get('artifacts', call.artifactId)
      const version =
        artifact?.taskId === call.taskId && artifact.editions.find((e) => e.version === call.version)
      check(version, 'missing', '未找到该任务的成果版本', 404)
      return preview(db, version.resource, call.offset)
    }
    case 'command': {
      const { action } = call.command
      check(
        action.kind === 'task.start' ||
          action.kind === 'task.send' ||
          action.kind === 'run.stop' ||
          action.kind === 'request.respond' ||
          action.kind === 'request.prepare',
        'forbidden',
        '此接口只支持任务提交、追问、回答问题和停止',
        403,
      )
      if (action.kind !== 'task.start') requireTask(action.taskId)
      if (action.kind === 'task.start' || action.kind === 'task.send') {
        check(
          !action.files?.length &&
            !action.methodId &&
            !action.skill &&
            (action.kind !== 'task.start' || !action.roots?.length),
          'forbidden',
          '不能从外部附加主机的私有资料',
          403,
        )
      } else {
        check(action.attempt, 'attempt_required', '请选择明确的轮次和尝试编号', 400)
      }
      if (scope.via === 'acp') {
        check(call.sessionId && !scope.workspace, 'missing_session', '请先打开编辑器会话', 400)
        const session = editorSession(db, origin, call.sessionId)
        if (action.kind === 'task.start') {
          // The first prompt and session binding share one receipt and transaction.
          return work.dispatch(actor, call.command, (receipt) => {
            check(!session.taskId && receipt.taskId, 'attached', '此会话已有任务，请重新加载')
            db.put('editorSessions', { ...session, taskId: receipt.taskId }, origin)
          })
        }
        check(session.taskId === action.taskId, 'wrong_session', '此消息不属于当前编辑器会话')
      }
      return work.dispatch(actor, call.command)
    }
  }
}
