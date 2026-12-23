import { z } from 'zod'
import { timingSafeEqual } from 'node:crypto'
import { digest, stable } from './store.ts'
import type { Work } from './work.ts'
import { check } from './errors.ts'
import type { Api } from './api.ts'
import { acceptMessage } from './channel/inbox.ts'
import { deliveryFile, type Transport } from './channel/dispatch.ts'
import type { ChannelRoute, Outgoing } from './channels.ts'
import { input, json } from './http.ts'

export type TelegramOptions = {
  token: string
  secret: string
  users: string[]
  agentId?: string
  files?: boolean
  endpoint?: string
}
const message = z.object({
  message_id: z.number().int(),
  message_thread_id: z.number().int().optional(),
  chat: z.object({ id: z.number().int() }),
  from: z.object({ id: z.number().int() }),
  text: z.string().min(1).max(64000),
})
const event = z.object({ update_id: z.number().int(), message: z.unknown().optional() })
export function telegramConfig(env = process.env): TelegramOptions | undefined {
  if (!env.CW_TELEGRAM_TOKEN) return
  const users = env.CW_TELEGRAM_USERS?.split(',')
    .map((v) => v.trim())
    .filter(Boolean)
  check(
    env.CW_TELEGRAM_SECRET && env.CW_TELEGRAM_SECRET.length >= 16 && users?.length,
    'telegram_config',
    '请提供 Telegram webhook 密钥和允许的发送人 ID',
  )
  return {
    token: env.CW_TELEGRAM_TOKEN,
    secret: env.CW_TELEGRAM_SECRET,
    users,
    agentId: env.CW_TELEGRAM_AGENT,
    files: env.CW_TELEGRAM_FILES === '1',
  }
}

/** One task per installation, chat, topic and sender. Acceptance and delivery have distinct receipts. */
export function telegram(work: Work, config: TelegramOptions): Transport {
  const db = work.db
  const account = digest(config.token.split(':')[0]!)
  const available = (r: ChannelRoute) =>
    r.channel === 'telegram' && r.account === account && config.users.includes(r.user)
  function receive(raw: unknown) {
    const update = event.parse(raw)
    const data = message.safeParse(update.message)
    if (!data.success) return // Ignore non-text update types.
    const m = data.data
    check(config.users.includes(String(m.from.id)), 'telegram_user', '此发送人未启用', 403)
    const thread = digest(stable([account, m.chat.id, m.message_thread_id, m.from.id]))
    const id = digest(stable([account, update.update_id]))
    const fingerprint = digest(stable(m))
    const route: ChannelRoute = {
      id: thread,
      account,
      channel: 'telegram',
      enabled: true,
      revision: 1,
      chat: String(m.chat.id),
      topic: m.message_thread_id,
      user: String(m.from.id),
      label:
        'Telegram · ' +
        m.chat.id +
        (m.message_thread_id !== undefined ? ' / 话题 ' + m.message_thread_id : '') +
        ' · ' +
        m.from.id,
    }
    acceptMessage(work, config, { route, id, fingerprint, messageId: m.message_id, text: m.text })
  }
  async function post(row: Outgoing, route: ChannelRoute, signal: AbortSignal) {
    const fields = {
      chat_id: route.chat,
      message_thread_id: route.topic,
      reply_parameters:
        row.message == null
          ? undefined
          : { message_id: row.message, allow_sending_without_reply: true },
    }
    let body: string | FormData
    if (row.file) {
      const file = row.file
      const bytes = deliveryFile(db, row)
      body = new FormData()
      for (const [k, v] of Object.entries(fields))
        if (v != null) body.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
      body.set('document', new Blob([new Uint8Array(bytes)]), file.name)
    } else body = JSON.stringify({ ...fields, text: row.text })
    const endpoint = config.endpoint ?? 'https://api.telegram.org'
    const res = await fetch(
      endpoint + '/bot' + config.token + (row.file ? '/sendDocument' : '/sendMessage'),
      {
        method: 'POST',
        redirect: 'error',
        headers: typeof body === 'string' ? { 'content-type': 'application/json' } : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(row.file ? 60000 : 20000)]),
        body,
      },
    )
    const result = z
      .object({ ok: z.boolean(), result: z.object({ message_id: z.number().int() }).optional() })
      .parse(await res.json())
    if (!result.ok) return undefined
    if (!result.result) throw Error('No Telegram receipt')
    return result.result.message_id
  }
  const handle: NonNullable<Api['channel']> = async (req, res, path) => {
    check(req.method === 'POST' && path === '/api/channel/telegram', 'missing', '没有这个入口', 404)
    const supplied = Buffer.from(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''))
    const expected = Buffer.from(config.secret)
    check(
      supplied.length === expected.length && timingSafeEqual(supplied, expected),
      'unauthorized',
      '渠道未授权',
      401,
    )
    receive(await input(req))
    json(res, { ok: true })
  }
  return {
    channel: 'telegram',
    status: () => 'webhook',
    available,
    files: !!config.files,
    post,
    handle,
  }
}
