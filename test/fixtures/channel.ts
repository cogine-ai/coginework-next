import { createServer } from 'node:http'
import { once } from 'node:events'
type Sent = {
  chat_id: string
  message_thread_id?: number
  text?: string
  document?: string
  name?: string
  reply_parameters?: { message_id: number }
}
export async function fakeTelegram(decide: (n: number) => 'lost' | 'rejected' | 'sent' = () => 'sent') {
  const sent: Sent[] = []
  const receiver = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const b of req) chunks.push(b)
    const body = Buffer.concat(chunks)
    if (req.url?.endsWith('/sendDocument')) {
      const form = await new Response(body, {
        headers: { 'content-type': String(req.headers['content-type']) },
      }).formData()
      const file = form.get('document') as File
      sent.push({
        chat_id: String(form.get('chat_id')),
        message_thread_id: Number(form.get('message_thread_id')),
        name: file.name,
        document: await file.text(),
        reply_parameters: JSON.parse(String(form.get('reply_parameters'))),
      })
    } else sent.push(JSON.parse(body.toString()))
    const outcome = decide(sent.length)
    if (outcome === 'lost') {
      res.destroy()
      return
    }
    if (outcome === 'rejected') {
      res.writeHead(400)
      res.end(JSON.stringify({ ok: false }))
      return
    }
    res.end(JSON.stringify({ ok: true, result: { message_id: 100 + sent.length } }))
  })
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  const address = receiver.address()
  if (!address || typeof address === 'string') throw Error('Missing address')
  const config = {
    endpoint: 'http://127.0.0.1:' + address.port,
    token: '000:test',
    secret: 'test-secret-for-loopback',
    users: ['42'],
  }
  const close = () => {
    receiver.closeAllConnections()
    receiver.close()
  }
  async function receive(url: string, id: number, text: string) {
    const res = await fetch(url + '/api/channel/telegram', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': config.secret },
      body: JSON.stringify({
        update_id: id,
        message: { message_id: id, chat: { id: 33 }, message_thread_id: 8, from: { id: 42 }, text },
      }),
    })
    if (!res.ok) throw Error(await res.text())
  }
  return { sent, config, close, receive }
}
