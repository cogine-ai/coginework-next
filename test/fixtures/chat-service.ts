import { createServer } from 'node:http'

type Message = { role: string; content: string; tool_call_id?: string }
export type Chat = {
  max_tokens?: number
  tool_choice?: string
  model: string
  messages: Message[]
  tools?: { function: { name: string } }[]
  stream?: boolean
}
type Answer =
  | {
      text: string
      finish?: 'stop' | 'length'
      beforeHeaders?: Promise<unknown>
      parts?: AsyncIterable<string>
      hold?: Promise<unknown>
      tail?: string
      streamError?: string
    }
  | { tool: string; args: unknown; beforeHeaders?: Promise<unknown> }
  | { status: number; error: string }

/** A scripted HTTP endpoint exercises Pi's real SSE decoder, request history and cancellation. */
export async function chatService(
  respond: (body: Chat, index: number) => Answer,
  options: {
    apiKey?: string
    id?: string
    usage?: (index: number) => Record<string, unknown> | undefined
  } = {},
) {
  const calls: Chat[] = []
  const ended: number[] = []
  const model = options.id ?? 'test-chat'
  const server = createServer(async (req, res) => {
    const error = (status: number, message: string) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { type: 'request', message } }))
    }
    if (options.apiKey && req.headers.authorization !== 'Bearer ' + options.apiKey)
      return error(401, 'wrong key')
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: model }] }))
      return
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST')
      return error(404, 'unknown request')
    req.setEncoding('utf8')
    let input = ''
    for await (const chunk of req) input += chunk
    const body = JSON.parse(input) as Chat
    const index = calls.push(body) - 1
    res.on('close', () => {
      ended.push(index)
    })
    const answer = respond(body, index)
    if ('status' in answer) return error(answer.status, answer.error)
    if ('beforeHeaders' in answer && answer.beforeHeaders) {
      await answer.beforeHeaders
      if (res.destroyed) return
    }
    if (!body.stream || body.model !== model) return error(422, 'unexpected model or transport')
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (delta: unknown, finish_reason: string | null = null) => {
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'completion-' + index,
            model,
            object: 'chat.completion.chunk',
            created: 1700000000,
            choices: [{ index: 0, delta, finish_reason }],
            ...(finish_reason
              ? {
                  usage: options.usage
                    ? options.usage(index)
                    : { prompt_tokens: 50, completion_tokens: 7, total_tokens: 57 },
                }
              : {}),
          }) +
          '\n\n',
      )
    }
    send({ role: 'assistant', content: '' })
    if ('tool' in answer) {
      send({
        tool_calls: [
          {
            index: 0,
            id: 'call-' + index,
            type: 'function',
            function: { name: answer.tool, arguments: JSON.stringify(answer.args) },
          },
        ],
      })
      send({}, 'tool_calls')
    } else {
      send({ content: answer.text })
      if (answer.parts)
        for await (const part of answer.parts) {
          if (res.destroyed) return
          send({ content: part })
        }
      if (answer.hold) await answer.hold
      if (res.destroyed) return
      if (answer.tail) send({ content: answer.tail })
      if (answer.streamError) {
        res.end(
          'data: ' +
            JSON.stringify({ error: { message: answer.streamError, type: 'api_error' } }) +
            '\n\n',
        )
        return
      }
      send({}, answer.finish ?? 'stop')
    }
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>((accept, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', accept)
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('unbound provider')
  return {
    calls,
    model,
    ended,
    baseUrl: 'http://127.0.0.1:' + addr.port + '/v1',
    close: () =>
      new Promise<void>((done) => {
        server.close(() => done())
        server.closeAllConnections()
      }),
  }
}
export function connection(baseUrl: string, apiKey?: string) {
  return {
    kind: 'add',
    revision: 0,
    baseUrl,
    apiKey,
    model: 'test-chat',
    name: '测试服务',
    vision: true,
    window: 32768,
    prefer: true,
  } as const
}
