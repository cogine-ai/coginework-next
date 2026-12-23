import { correctionText } from '../../protocol/revisions.ts'
import { fileURLToPath } from 'node:url'
import { isAbsolute, relative, sep } from 'node:path'
import {
  RequestError,
  type AgentContext,
  type ClientCapabilities,
  type PromptRequest,
  type SessionUpdate,
} from '@agentclientprotocol/sdk'
import type { EditorSession } from '../../protocol/delegation.ts'
import type { TaskClient } from '../../protocol/client.ts'

export const invalid = (message: string) => new RequestError(-32602, message)

export async function input(
  client: AgentContext,
  capabilities: ClientCapabilities,
  entry: EditorSession,
  prompt: PromptRequest['prompt'],
  signal: AbortSignal,
) {
  let text = ''
  for (const block of prompt) {
    if (signal.aborted) break
    if (block.type === 'text') text += block.text
    else if (block.type === 'resource' && 'text' in block.resource)
      text +=
        '\n\n编辑器提供的资料 ' + JSON.stringify(block.resource.uri) + '\n' + block.resource.text + '\n'
    else if (block.type === 'resource_link') {
      if (!capabilities.fs?.readTextFile) throw invalid('编辑器没有提供文件读取能力，请选中文字发送。')
      let path: string
      try {
        path = fileURLToPath(block.uri)
      } catch {
        throw invalid('请发送当前项目中的文件链接或直接附上文字。')
      }
      const name = relative(entry.cwd, path)
      if (!name || isAbsolute(name) || name === '..' || name.startsWith('..' + sep))
        throw invalid('引用的文件超出当前编辑器项目。')
      // Only the editor can supply these bytes, including unsaved selections.
      const { content } = await client.request(
        'fs/read_text_file',
        { sessionId: entry.id, path },
        { cancellationSignal: signal, stopWaitingOnCancel: true },
      )
      text += '\n\n编辑器提供的资料 ' + JSON.stringify(name) + '\n' + content + '\n'
    } else throw invalid('当前编辑器连接仅接收文字、内嵌文本和选中的文本文件。')
    if (text.length > 64000) throw invalid('消息与参考资料合计超过 64000 字符，请选择相关段落。')
  }
  if (!text.trim() && !signal.aborted) throw invalid('消息不能为空。')
  return text
}

export type Send = (update: SessionUpdate) => Promise<void>
export const chunk = (text: string, user = false): SessionUpdate => ({
  sessionUpdate: user ? 'user_message_chunk' : 'agent_message_chunk',
  content: { type: 'text', text },
})

export async function replay(tasks: TaskClient, taskId: string, send: Send, signal: AbortSignal) {
  // Read the bounded pages newest-first, then stream events chronologically.
  const pages = []
  let before: number | undefined
  do {
    signal.throwIfAborted()
    const page = await tasks.item(taskId, before)
    pages.push(
      page.turns
        .filter((t) => t.status !== 'queued' && t.status !== 'removed')
        .map((t) => ({
          text: t.text,
          reply: t.reply,
          correction: correctionText(t) || undefined,
          error: t.error,
          status: t.status,
        })),
    )
    before = page.before
  } while (before)
  for (const turns of pages.reverse())
    for (const t of turns) {
      signal.throwIfAborted()
      await send(chunk(t.text, true))
      if (t.correction) await send(chunk(t.correction, true))
      if (t.reply) await send(chunk(t.reply))
      if (t.error) await send(chunk('\n\n' + t.error))
      else if (t.status === 'stopped') await send(chunk('\n\n已停止。'))
    }
}
