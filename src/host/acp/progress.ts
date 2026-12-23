import { verifiedFiles } from '../../protocol/delivery.ts'
import {
  RequestError,
  type AgentContext,
  type PromptResponse,
  type ToolCallStatus,
} from '@agentclientprotocol/sdk'
import { RemoteError, type TaskClient } from '../../protocol/client.ts'
import { envelope, type Address } from '../../protocol/commands.ts'
import type { Request, Step } from '../../protocol/views.ts'
import { chunk, type Send } from './messages.ts'
import { outcomeNotice } from '../../protocol/outcome.ts'

type Watch = {
  tasks: TaskClient
  address: Address
  taskId: string
  turnId: string
  sessionId: string
  send: Send
  client: AgentContext
  forms: boolean
  url: string
  signal: AbortSignal
  cancel: AbortSignal
}

const statuses: Record<Step['status'], ToolCallStatus> = {
  running: 'in_progress',
  done: 'completed',
  error: 'failed',
  waiting: 'pending',
}
async function ask(w: Watch, question: Request, signal: AbortSignal) {
  const request = await w.client.request(
    'elicitation/create',
    {
      sessionId: w.sessionId,
      mode: 'form',
      message: [question.title, question.detail].filter(Boolean).join('\n'),
      requestedSchema: {
        type: 'object',
        properties: { answer: { type: 'string', title: '你的回答', minLength: 1, maxLength: 64000 } },
        required: ['answer'],
      },
    },
    { cancellationSignal: signal, stopWaitingOnCancel: true },
  )
  if (signal.aborted || request.action !== 'accept') return
  const answer = (request.content as { answer?: unknown } | null)?.answer
  if (typeof answer !== 'string' || !answer.trim()) return
  await w.tasks.dispatch(
    envelope(w.address, {
      kind: 'request.respond',
      taskId: w.taskId,
      turnId: w.turnId,
      attempt: 1,
      requestId: question.id,
      revision: question.revision,
      answer,
    }),
    w.sessionId,
  )
}

// Cancellation belongs to this admitted prompt, never "whatever is active"
// in the session by the time the host receives the request.
async function stop(w: Watch) {
  try {
    await w.tasks.dispatch(
      envelope(w.address, {
        kind: 'run.stop',
        taskId: w.taskId,
        turnId: w.turnId,
        attempt: 1,
      }),
      w.sessionId,
    )
  } catch (error) {
    if (!(error instanceof RemoteError) || !['not_current', 'wrong_attempt'].includes(error.code))
      throw error
  }
}

export async function follow(w: Watch): Promise<PromptResponse> {
  const { taskId, turnId, tasks, send } = w
  const reported = new Map<string, ToolCallStatus>()
  const questions = new Map<string, AbortController>()
  let sent = '',
    token: string | undefined,
    stopping = false
  const signal = AbortSignal.any([w.signal, w.cancel])
  const link = '[在 CogineWork 查看](' + w.url + '/#task=' + taskId + ')'
  try {
    for (;;) {
      if (w.cancel.aborted && !stopping) {
        await stop(w)
        stopping = true
        token = undefined
      }
      w.signal.throwIfAborted()
      const poll = stopping ? w.signal : signal
      const frame = await tasks
        .progress(taskId, turnId, token, AbortSignal.any([poll, AbortSignal.timeout(25000)]))
        .catch((e) => {
          if (!stopping && w.cancel.aborted) return undefined
          throw e
        })
      if (!frame || frame.token === token) continue
      const t = frame.turn
      token = frame.token
      if (t.attempt !== 1) return { stopReason: 'cancelled' }
      for (const step of t.steps) {
        const before = reported.get(step.id)
        const status = statuses[step.status]
        if (before === status) continue
        const toolCallId = turnId + '-' + step.id
        const title = step.summary || step.name
        await send(
          before
            ? { sessionUpdate: 'tool_call_update', toolCallId, title, status }
            : { sessionUpdate: 'tool_call', toolCallId, title, name: step.name, status },
        )
        reported.set(step.id, status)
      }
      for (const q of t.requests) {
        if (q.answer || t.status !== 'waiting') {
          questions.get(q.id)?.abort()
          continue
        }
        if (questions.has(q.id)) continue
        const controller = new AbortController()
        questions.set(q.id, controller)
        await send(chunk('\n\n' + q.title + ' · ' + link + '\n\n'))
        if (q.kind === 'question' && w.forms) {
          // Keep watching the host: a phone may answer before the editor does.
          void ask(w, q, AbortSignal.any([controller.signal, signal])).catch(() => {})
        }
      }
      if (t.reply && !stopping && t.reply !== sent) {
        const delta = t.reply.startsWith(sent) ? t.reply.slice(sent.length) : '\n\n' + t.reply
        if (delta) await send(chunk(delta))
        sent = t.reply
      }
      if (t.status === 'stopped' || t.status === 'removed') return { stopReason: 'cancelled' }
      if (t.status === 'failed')
        throw new RequestError(-32000, t.error ?? '工作执行失败', { taskId, turnId })
      if (t.status === 'done') {
        const notice = outcomeNotice(t)
        if (notice) await send(chunk('\n\n' + notice))
        for (const file of verifiedFiles(t))
          await send(
            chunk('\n\n' + (file.archive ?? file).name + ' · 第 ' + file.version + ' 版 · ' + link),
          )
        return {
          stopReason: 'end_turn',
          _meta: {
            'coginework/task': {
              taskId,
              turnId,
              usage: t.usage,
              actions: t.actions,
              outcome: t.outcome,
            },
          },
        }
      }
    }
  } finally {
    for (const form of questions.values()) form.abort()
  }
}
