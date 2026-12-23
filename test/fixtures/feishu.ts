import { once } from 'node:events'
import { createServer } from 'node:http'
import protobuf from 'protobufjs'
import WebSocket, { WebSocketServer } from 'ws'
import { until } from '../helpers.ts'

// A local peer, not a stub of the SDK. Decode the SDK's acknowledgements
// over the same socket used to send v2 message events.
const frame = protobuf
  .parse(
    `syntax = "proto2";
message Header { required string key=1; required string value=2; }
message Frame {
  required uint64 seq=1; required uint64 log=2;
  required int32 service=3; required int32 method=4;
  repeated Header headers=5; optional bytes payload=8;
}`,
  )
  .root.lookupType('Frame')
type Header = { key: string; value: string }
type Packet = { method: number; headers: Header[]; payload: Uint8Array }
type Sent = {
  path: string
  body: {
    content: string
    msg_type: string
    uuid: string
    receive_id?: string
    reply_in_thread?: boolean
  }
}
export function message(
  messageId: string,
  text: string,
  group = false,
  user = 'ou_local',
  tenant = 'local',
) {
  return {
    schema: '2.0',
    header: {
      event_type: 'im.message.receive_v1',
      app_id: 'cli_0000000000000001',
      event_id: 'ev_' + messageId,
      tenant_key: tenant,
      create_time: String(Date.now()),
    },
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: user }, tenant_key: tenant },
      message: {
        message_id: messageId,
        chat_id: group ? 'oc_project' : 'oc_person',
        chat_type: group ? 'group' : 'p2p',
        message_type: 'text',
        create_time: String(Date.now()),
        content: JSON.stringify({ text: group ? '@_bot ' + text : text }),
        mentions: group ? [{ id: { open_id: 'ou_robot' }, key: '@_bot', name: 'Bot' }] : [],
      },
    },
  }
}

type Quoted = {
  name: string
  bytes: Buffer
  user?: string
  chat?: string
  kind?: 'file' | 'image' | 'text'
  wait?: Promise<void>
}
export function quote(id: string, parent: string, text: string, group = false) {
  const result = message(id, text, group)
  Object.assign(result.event.message, { parent_id: parent })
  return result
}

export async function fakeFeishu(decide: (n: number) => 'lost' | 'sent' | 'declined' = () => 'sent') {
  let socket: WebSocket | undefined
  let count = 0,
    handshakes = 0,
    endpoint = ''
  const sent: Sent[] = []
  const refs = new Map<string, Quoted>()
  const reads: string[] = []
  const downloads: string[] = []
  const files: { name: string; bytes: Buffer }[] = []
  const acks = new Map<string, number>()
  const problems: string[] = []
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const data of req) parts.push(data)
    const input = Buffer.concat(parts)
    const path = new URL(req.url!, 'http://127.0.0.1').pathname
    res.setHeader('Content-Type', 'application/json')
    function respond(data: unknown) {
      res.end(JSON.stringify(data))
    }
    if (path === '/callback/ws/endpoint') {
      const body = JSON.parse(input.toString())
      if (body.AppID !== 'cli_0000000000000001' || body.AppSecret !== 'fixture-secret')
        problems.push('wrong app')
      handshakes++
      return respond({
        code: 0,
        msg: 'ok',
        data: {
          URL: endpoint.replace('http:', 'ws:') + '/ws?device_id=local&service_id=42',
          ClientConfig: {
            PingInterval: 30,
            ReconnectCount: 9,
            ReconnectInterval: 1,
            ReconnectNonce: 0,
          },
        },
      })
    }
    if (path.endsWith('/auth/v3/tenant_access_token/internal'))
      return respond({ code: 0, msg: 'ok', tenant_access_token: 'fixture-token', expire: 7200 })
    if (req.headers.authorization !== 'Bearer fixture-token') problems.push('missing tenant token')
    if (req.method === 'GET') {
      const params = new URL(req.url!, endpoint).searchParams
      const resource = path.match(/^\/open-apis\/im\/v1\/messages\/([^/]+)(?:\/resources\/([^/]+))?$/)
      const id = resource?.[1] ?? ''
      const ref = refs.get(id)
      const key = 'file_' + id
      if (!resource?.[2]) {
        reads.push(id)
        if (!ref) return respond({ code: 230001, msg: 'private response must not be forwarded' })
        if (params.get('user_id_type') !== 'open_id') problems.push('wrong sender data')
        const item = {
          message_id: id,
          chat_id: ref.chat ?? 'oc_person',
          msg_type: ref.kind ?? 'file',
          deleted: false,
          sender: { sender_type: 'user', id_type: 'open_id', id: ref.user ?? 'ou_local' },
          body: {
            content: JSON.stringify(
              ref.kind === 'image' ? { image_key: key } : { file_key: key, file_name: ref.name },
            ),
          },
        }
        return respond({ code: 0, data: { items: [item] } })
      }
      downloads.push(id)
      if (!ref || resource[2] !== key || params.get('type') !== (ref.kind ?? 'file')) {
        problems.push('wrong download')
        return respond({ code: 230001 })
      }
      res.setHeader('Content-Type', 'application/octet-stream')
      res.setHeader('Content-Length', ref.bytes.length)
      res.write(ref.bytes.subarray(0, 1))
      if (ref.wait) await ref.wait
      return res.end(ref.bytes.subarray(1))
    }
    if (path === '/open-apis/im/v1/files') {
      const form = await new Response(input, {
        headers: { 'content-type': String(req.headers['content-type']) },
      }).formData()
      // SDK uploads a raw multipart field with its filename in file_name.
      // The Web FormData parser treats a field without filename= as UTF-8.
      const field = input.indexOf('name="file"')
      const start = input.indexOf('\r\n\r\n', field) + 4
      const end = input.indexOf(
        Buffer.concat([Buffer.from('\r\n'), input.subarray(0, input.indexOf('\r\n'))]),
        start,
      )
      if (field < 0 || start < 4 || end < start) problems.push('multipart file field missing')
      files.push({ name: String(form.get('file_name')), bytes: input.subarray(start, end) })
      return respond({ code: 0, data: { file_key: 'file_' + files.length } })
    }
    if (/^\/open-apis\/im\/v1\/messages(?:\/[^/]+\/reply)?$/.test(path)) {
      sent.push({ path, body: JSON.parse(input.toString()) })
      const result = decide(sent.length)
      if (result === 'lost') return res.destroy()
      if (result === 'declined') return respond({ code: 230001, msg: 'test rejected' })
      return respond({ code: 0, msg: 'ok', data: { message_id: 'om_sent' + sent.length } })
    }
    problems.push(path)
    res.statusCode = 404
    respond({ code: 404 })
  })
  const sockets = new WebSocketServer({ server })
  sockets.on('connection', (client) => {
    client.on('message', (bytes) => {
      const packet = frame.decode(bytes as Buffer) as unknown as Packet
      if (packet.method === 0) {
        // The server can accept before the SDK has processed its HTTP 101.
        // A data frame sent then may be read in the handshake itself. Wait
        // for the SDK's opening ping on this socket before offering events.
        if (packet.headers.some((h) => h.key === 'type' && h.value === 'ping')) socket = client
        client.send(
          frame
            .encode({
              seq: 0,
              log: 0,
              service: 42,
              method: 0,
              headers: [{ key: 'type', value: 'pong' }],
            })
            .finish(),
        )
        return
      }
      const id = packet.headers.find((h) => h.key === 'message_id')!.value
      acks.set(id, JSON.parse(Buffer.from(packet.payload).toString()).code)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const info = server.address()
  if (!info || typeof info === 'string') throw Error('missing peer')
  endpoint = 'http://127.0.0.1:' + info.port
  const config = {
    endpoint,
    appId: 'cli_0000000000000001',
    appSecret: 'fixture-secret',
    users: ['ou_local'],
    bot: 'ou_robot',
    groups: ['oc_project'],
  }
  async function connected() {
    return until(() => socket?.readyState === WebSocket.OPEN && socket, 'real SDK websocket')
  }
  async function receive(event: ReturnType<typeof message>) {
    const client = await connected()
    const serial = ++count
    const id = 'event-' + serial
    const headers = Object.entries({
      type: 'event',
      message_id: id,
      sum: '1',
      seq: '0',
      trace_id: 'trace',
    }).map(([key, value]) => ({ key, value }))
    client.send(
      frame
        .encode({
          seq: serial,
          log: serial,
          method: 1,
          service: 42,
          headers,
          payload: Buffer.from(JSON.stringify(event)),
        })
        .finish(),
    )
    return until(() => acks.get(id), 'v2 message ack ' + id)
  }
  async function close() {
    for (const peer of sockets.clients) peer.terminate()
    sockets.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return {
    config,
    connected,
    receive,
    sent,
    refs,
    reads,
    downloads,
    files,
    problems,
    close,
    handshakes: () => handshakes,
    drop: () => socket?.terminate(),
  }
}
