// Import the SDK only here. Its protobuf runtime configuration is process-
// global inside a JS isolate and must not modify the model providers' copy.
import * as sdk from '@larksuiteoapi/node-sdk'
import type { HttpInstance } from '@larksuiteoapi/node-sdk'
import { imageSize } from 'image-size'
import { parentPort, workerData } from 'node:worker_threads'
import type { ChannelConnection } from '../../protocol/channels.ts'
import { request, respond, type SocketEvent, type WorkerRequest } from './feishu-port.ts'
import type { FeishuOptions } from './feishu.ts'
const port = parentPort!
const config = workerData as Pick<FeishuOptions, 'appId' | 'appSecret' | 'endpoint'>
const domain = config.endpoint ?? sdk.Domain.Feishu
// Keep SDK retry diagnostics out of the host log. Expose connection state
// only, never event bodies, URLs containing credentials or incoming headers.
function quiet() {}
const logger = { error: quiet, warn: quiet, info: quiet, debug: quiet, trace: quiet }
// The SDK's default interceptors already return the response body.
const base = sdk.defaultHttpInstance as HttpInstance
const httpInstance: HttpInstance = Object.create(base)
httpInstance.request = (opts) => {
  const request = {
    ...opts,
    timeout: opts.timeout || 20000,
    maxRedirects: 0,
    ...(config.endpoint ? { proxy: false } : {}),
  }
  return base.request(request)
}
const auth = { domain, appId: config.appId, appSecret: config.appSecret, logger, httpInstance }
const { im } = new sdk.Client(auth)

function change(state: ChannelConnection['state']) {
  port.postMessage({ kind: 'status', state } satisfies SocketEvent)
}
const events = new sdk.EventDispatcher({ logger }).register({
  'im.message.receive_v1': async (raw) => {
    await request(port, { kind: 'event', raw })
  },
})
const client = new sdk.WSClient({
  ...auth,
  onReady: () => change('connected'),
  onReconnected: () => change('connected'),
  onReconnecting: () => change('reconnecting'),
  onError: () => change('failed'),
})
void client.start({ eventDispatcher: events }).catch(() => change('failed'))

async function download(job: Extract<WorkerRequest, { kind: 'read' }>) {
  const stop = new AbortController()
  job.reply.once('close', () => stop.abort())
  const meta = await im.v1.message.get({
    path: { message_id: job.messageId },
    params: { user_id_type: 'open_id' },
  })
  const m = meta.data?.items?.[0]
  stop.signal.throwIfAborted()
  if (meta.code || !m || m.message_id !== job.messageId || m.chat_id !== job.chat || m.deleted)
    throw Error('Unavailable parent message')
  // A normal reply to previous text, including the bot's response, has no file.
  if (m.msg_type === 'text') return
  if (
    (m.msg_type !== 'file' && m.msg_type !== 'image') ||
    !m.body ||
    m.sender?.sender_type !== 'user' ||
    m.sender.id_type !== 'open_id' ||
    m.sender.id !== job.user
  )
    throw Error('Unsupported reference')
  const data = JSON.parse(m.body.content) as Record<string, unknown>
  const key = m.msg_type === 'file' ? data.file_key : data.image_key
  if (typeof key !== 'string' || !/^[\w-]+$/.test(key)) throw Error('Invalid file identifier')
  const file = await im.v1.messageResource.get({
    path: { message_id: job.messageId, file_key: key },
    params: { type: m.msg_type },
  })
  const stream = file.getReadableStream()
  const cancel = () => stream.destroy()
  stop.signal.addEventListener('abort', cancel, { once: true })
  let size = 0
  const chunks: Buffer[] = []
  try {
    stop.signal.throwIfAborted()
    if (String(file.headers?.['content-type']).includes('application/json'))
      throw Error('Resource not available')
    for await (const chunk of stream) {
      size += chunk.length
      if (size > job.limit) throw Error('Too large')
      chunks.push(chunk)
    }
    if (!size) throw Error('Empty file')
  } finally {
    stop.signal.removeEventListener('abort', cancel)
    stream.destroy()
  }
  // An exact-size ArrayBuffer can be transferred, even for a tiny CSV.
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (m.msg_type === 'image') {
    const type = imageSize(bytes).type
    if (!type || !['png', 'jpg', 'gif', 'webp'].includes(type)) throw Error('Unsupported image')
    return { name: '引用图片.' + type, bytes }
  }
  if (typeof data.file_name !== 'string') throw Error('Missing filename')
  return { name: data.file_name, bytes }
}

async function transmit(job: Exclude<WorkerRequest, { kind: 'read' }>) {
  if (job.kind === 'upload') {
    const uploaded = await im.v1.file.create({
      data: { file_type: 'stream', file_name: job.name, file: Buffer.from(job.bytes) },
    })
    return uploaded?.file_key
  }
  const data = { content: job.content, msg_type: job.file ? 'file' : 'text', uuid: job.uuid }
  const result = job.replyTo
    ? await im.v1.message.reply({
        path: { message_id: job.replyTo },
        data: { ...data, ...(job.inThread ? { reply_in_thread: true } : {}) },
      })
    : await im.v1.message.create({
        params: { receive_id_type: 'chat_id' },
        data: { ...data, receive_id: job.chat },
      })
  if (result.code !== undefined && result.code !== 0) return
  if (!result.data?.message_id) throw Error('Missing Feishu receipt')
  return result.data.message_id
}
port.on('message', (job: WorkerRequest) => {
  if (job.kind === 'read') {
    void download(job).then(
      (file) => respond(job.reply, { ok: true, file }),
      () => respond(job.reply, { ok: false }),
    )
    return
  }
  void transmit(job).then(
    (id) => respond(job.reply, { ok: true, id }),
    () => respond(job.reply, { ok: false }),
  )
})
