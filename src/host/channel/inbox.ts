import { envelope, type Action } from '../../protocol/commands.ts'
import { check } from '../errors.ts'
import { watchReply, type ChannelRoute } from '../channels.ts'
import type { Work } from '../work.ts'

export type Incoming = {
  id: string
  fingerprint: string
  route: ChannelRoute
  messageId: string | number
  text: string
  reference?: string
}
export type ChannelPolicy = { agentId?: string; files?: boolean }

// One commit covers work acceptance, the provider receipt, the current
// conversation binding and the destination for this particular turn.
export function acceptMessage(work: Work, config: ChannelPolicy, event: Incoming) {
  const db = work.db
  const { id, fingerprint, messageId, reference } = event
  const { id: thread, account, channel } = event.route
  const known = db.get('incoming', id)
  if (known) {
    check(known.fingerprint === fingerprint, 'duplicate', '重复编号内容不一致')
    return
  }
  const previous = db.get('channelRoutes', thread)
  // Disabled routes stay silent until the owner explicitly reopens them.
  if (previous && !previous.enabled) return

  const route = previous ?? event.route
  const binding = db.get('chatLinks', thread)
  const task = binding ? db.get('tasks', binding.taskId) : undefined
  const text = event.text.replace(/^\/new(?:\s+|$)/, '').trim() || '你好'
  const active = task?.active ? db.get('turns', task.active) : undefined
  const question =
    active && db.get('replyWatches', active.id)?.routeId === thread
      ? active.requests.find(
          (q) => q.kind === 'question' && q.revision === active.revision && !q.answer,
        )
      : undefined
  let action: Action
  if (!task || task.archived || /^\/new(?:\s|$)/.test(event.text)) {
    action = { kind: 'task.start', agentId: config.agentId ?? 'default', text }
  } else if (active && question) {
    action = {
      kind: 'request.respond',
      taskId: task.id,
      turnId: active.id,
      attempt: active.attempt,
      requestId: question.id,
      revision: question.revision,
      answer: text,
    }
  } else action = { kind: 'task.send', taskId: task.id, text }
  work.dispatch(
    { subject: channel + '-' + thread, access: 'control', origin: channel },
    envelope(db.identity, action, id),
    (r) => {
      const taskId = r.taskId!,
        turnId = r.turnId!
      if (!previous) db.put('channelRoutes', route, account, 'on')
      watchReply(
        db,
        route,
        r,
        !!config.files,
        messageId,
        action.kind === 'request.respond' ? undefined : reference,
      )
      db.put('chatLinks', { id: thread, taskId })
      db.put(
        'incoming',
        {
          id,
          fingerprint,
          taskId,
          turnId,
          chat: route.chat,
          topic: route.topic,
          message: messageId,
          routeId: thread,
          delivery: 'linked',
        },
        taskId,
        'linked',
      )
    },
  )
}
