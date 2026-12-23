import { releaseVersion } from '../version.ts'
import { normalize } from 'node:path'
import { Readable, Writable } from 'node:stream'
import {
  AgentApp,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type ClientCapabilities,
  type NewSessionRequest,
} from '@agentclientprotocol/sdk'
import { RemoteError, type TaskClient } from '../../protocol/client.ts'
import { envelope, type Command } from '../../protocol/commands.ts'
import type { EditorSession } from '../../protocol/delegation.ts'
import { input, invalid, replay, type Send } from './messages.ts'
import { follow } from './progress.ts'

type Settings = { agentId: string; model?: string; url: string }
function project(params: NewSessionRequest) {
  if (params.mcpServers.length) throw invalid('请在主机的扩展设置中连接 MCP。')
  if (params.additionalDirectories?.length || params.systemPrompt)
    throw invalid('此连接不加载额外目录或系统提示。')
  if (!params.cwd.trim()) throw invalid('请指定项目目录。')
  return normalize(params.cwd)
}

async function admit(tasks: TaskClient, sessionId: string, cmd: Command) {
  try {
    return await tasks.dispatch(cmd, sessionId)
  } catch (e) {
    if (e instanceof RemoteError) throw new RequestError(-32000, e.message, { code: e.code })
    const found = await tasks.receipt(cmd.commandId).catch(() => undefined)
    if (found?.state === 'accepted') return found.receipt
    throw new RequestError(-32000, '回复中断，请先在工作台核对任务。', { commandId: cmd.commandId })
  }
}

export function editorAgent(tasks: TaskClient, settings: Settings) {
  const app = new AgentApp({ name: 'coginework' })
  let capabilities: ClientCapabilities = {}
  const opened = new Map<string, EditorSession>()
  const active = new Map<string, AbortController>()
  const loading = new Set<string>()
  app.onRequest('initialize', ({ params }) => {
    capabilities = params.clientCapabilities ?? {}
    return {
      protocolVersion: PROTOCOL_VERSION,
      agentInfo: { name: 'coginework', title: 'CogineWork Next', version: releaseVersion },
      authMethods: [],
      agentCapabilities: {
        loadSession: true,
        sessionCapabilities: { list: {} },
        promptCapabilities: { embeddedContext: true },
      },
    }
  })
  app.onRequest('session/new', async ({ params }) => {
    const session = await tasks.session(project(params))
    opened.set(session.id, session)
    return { sessionId: session.id }
  })
  app.onRequest('session/list', async ({ params }) => {
    if (params.cursor != null && !/^[1-9]\d{0,15}$/.test(params.cursor)) throw invalid('分页位置无效。')
    return tasks.sessions(
      params.cwd ? normalize(params.cwd) : undefined,
      params.cursor ? Number(params.cursor) : undefined,
    )
  })
  app.onRequest('session/load', async ({ params, client, signal }) => {
    const { sessionId } = params
    if (active.has(sessionId) || loading.has(sessionId)) throw invalid('会话正在使用。')
    loading.add(sessionId)
    try {
      const entry = await tasks.session(project(params), sessionId)
      if (entry.taskId)
        await replay(
          tasks,
          entry.taskId,
          (update) => client.notify('session/update', { sessionId, update }),
          signal,
        )
      opened.set(sessionId, entry)
      return {}
    } finally {
      loading.delete(sessionId)
    }
  })
  app.onNotification('session/cancel', ({ params }) => {
    active.get(params.sessionId)?.abort()
  })
  app.onRequest('session/prompt', async ({ params, client, signal }) => {
    const { sessionId } = params
    const entry = opened.get(sessionId)
    if (!entry) throw invalid('请先加载会话。')
    if (active.has(sessionId) || loading.has(sessionId)) throw invalid('上一条消息仍在处理。')
    const cancel = new AbortController()
    active.set(sessionId, cancel)
    try {
      const text = await input(
        client,
        capabilities,
        entry,
        params.prompt,
        AbortSignal.any([cancel.signal, signal]),
      ).catch((e) => {
        if (cancel.signal.aborted) return ''
        throw e
      })
      const address = await tasks.home()
      if (cancel.signal.aborted) return { stopReason: 'cancelled' as const }
      signal.throwIfAborted()
      const cmd = envelope(
        address,
        entry.taskId
          ? { kind: 'task.send', taskId: entry.taskId, text, whenBusy: 'reject' }
          : { kind: 'task.start', text, agentId: settings.agentId, model: settings.model },
      )
      const { taskId, turnId } = await admit(tasks, sessionId, cmd)
      if (!taskId || !turnId) throw new RequestError(-32000, '主机缺少任务回执。')
      entry.taskId = taskId
      const send: Send = (update) => client.notify('session/update', { sessionId, update })
      return await follow({
        tasks,
        address,
        taskId,
        turnId,
        sessionId,
        client,
        forms: !!capabilities.elicitation?.form,
        send,
        url: settings.url,
        signal,
        cancel: cancel.signal,
      })
    } finally {
      active.delete(sessionId)
    }
  })
  return app
}
export async function serveAcp(tasks: TaskClient, settings: Settings) {
  const stream = ndJsonStream(
    Writable.toWeb(process.stdout),
    Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
  )
  const connection = editorAgent(tasks, settings).connect(stream)
  await connection.closed
}
