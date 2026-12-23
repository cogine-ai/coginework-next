import { Worker } from 'node:worker_threads'
import { maxResourceBytes } from '../files/resources.ts'
import { request, readRequest, respond, type SocketEvent } from './feishu-port.ts'
import { z } from 'zod'
import type { ChannelConnection } from '../../protocol/channels.ts'
import { digest, stable } from '../store.ts'
import { check } from '../errors.ts'
import type { Work } from '../work.ts'
import { acceptMessage, type ChannelPolicy, type Incoming } from './inbox.ts'
import { deliveryFile, type Transport } from './dispatch.ts'

export type FeishuOptions = ChannelPolicy & {
  appId: string
  appSecret: string
  users: string[]
  groups?: string[]
  bot?: string
  inputs?: boolean
  // Only the host's in-process composition root can supply a local fixture.
  endpoint?: string
}

function ids(input?: string) {
  return (
    input
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean) ?? []
  )
}
export function feishuConfig(env = process.env): FeishuOptions | undefined {
  const appId = env.CW_FEISHU_APP_ID,
    appSecret = env.CW_FEISHU_APP_SECRET
  if (!appId && !appSecret) return
  const users = ids(env.CW_FEISHU_USERS),
    groups = ids(env.CW_FEISHU_GROUPS)
  const bot = env.CW_FEISHU_BOT_ID
  check(
    appId &&
      /^cli_[0-9a-f]{16}$/i.test(appId) &&
      appSecret &&
      users.length &&
      users.every((id) => /^ou_[\w-]+$/.test(id)),
    'feishu_config',
    '请提供飞书应用凭据和允许的发送人 open_id',
  )
  check(
    !groups.length || (bot && /^ou_[\w-]+$/.test(bot) && groups.every((id) => /^oc_[\w-]+$/.test(id))),
    'feishu_groups',
    '启用群聊需要群 chat_id 和机器人 open_id',
  )
  return {
    appId,
    appSecret,
    users,
    groups,
    bot,
    inputs: env.CW_FEISHU_INPUTS === '1',
    files: env.CW_FEISHU_FILES === '1',
    agentId: env.CW_FEISHU_AGENT,
  }
}

const messageText = z.object({ text: z.string().max(64000) })
const incoming = z.object({
  app_id: z.string(),
  tenant_key: z.string().min(1),
  sender: z.object({
    sender_type: z.literal('user'),
    sender_id: z.object({ open_id: z.string().min(1) }),
  }),
  message: z.object({
    message_id: z.string().regex(/^om_[\w-]+$/),
    parent_id: z.string().optional(),
    chat_id: z.string().min(1),
    chat_type: z.enum(['p2p', 'group']),
    thread_id: z.string().optional(),
    message_type: z.literal('text'),
    content: z.string(),
    mentions: z
      .array(z.object({ key: z.string(), id: z.object({ open_id: z.string().optional() }) }))
      .optional(),
  }),
})
// The SDK emits the flattened v2 event. Feishu can deliver the same
// message under another event ID, so deduplicate by message ID instead.
export function feishuMessage(
  config: FeishuOptions,
  account: string,
  raw: unknown,
): Incoming | undefined {
  const parsed = incoming.safeParse(raw)
  if (!parsed.success) return
  const { sender, app_id, tenant_key: tenant, message: m } = parsed.data
  const user = sender.sender_id.open_id
  if (app_id !== config.appId || !config.users.includes(user) || user === config.bot) return
  const group = m.chat_type === 'group'
  const mention = config.bot && m.mentions?.find((a) => a.id.open_id === config.bot)?.key
  if (group && (!config.groups?.includes(m.chat_id) || !mention)) return
  let text: string
  try {
    text = messageText.parse(JSON.parse(m.content)).text.trim()
  } catch {
    return
  }
  if (mention) text = text.replaceAll(mention, '').trim()
  if (!text) return
  const topic = m.thread_id || undefined
  const routeId = digest(stable([account, tenant, m.chat_id, topic, user]))
  return {
    id: digest(stable([account, tenant, m.message_id])),
    fingerprint: digest(stable(m.parent_id ? [routeId, text, m.parent_id] : [routeId, text])),
    reference: !group && config.inputs && m.parent_id ? m.parent_id : undefined,
    route: {
      id: routeId,
      channel: 'feishu',
      account,
      tenant,
      group,
      user,
      chat: m.chat_id,
      topic,
      enabled: true,
      revision: 1,
      label:
        '飞书 · ' +
        (group ? '群聊 ' + m.chat_id.slice(-8) + ' · ' : '') +
        user.slice(-8) +
        (topic ? ' · 话题 ' + topic.slice(-6) : ''),
    },
    text,
    messageId: m.message_id,
  }
}

export function feishu(work: Work, config: FeishuOptions): Transport {
  const account = digest(stable(['feishu', config.appId]))
  const worker = new Worker(
    new URL(
      import.meta.url.endsWith('.ts') ? './feishu-worker.ts' : './feishu-worker.js',
      import.meta.url,
    ),
    {
      workerData: { appId: config.appId, appSecret: config.appSecret, endpoint: config.endpoint },
      execArgv: [],
      env: {},
    },
  )
  let closed = false
  let state: ChannelConnection['state'] = 'connecting'
  function change(next: ChannelConnection['state']) {
    if (closed || state === next) return
    state = next
    work.db.publish({ type: 'changed', cursor: work.db.cursor })
  }
  worker.on('error', () => change('failed'))
  worker.on('exit', () => change('failed'))
  worker.on('message', (data: SocketEvent) => {
    if (closed) return
    if (data.kind === 'status') return change(data.state)
    try {
      const event = feishuMessage(config, account, data.raw)
      if (event) acceptMessage(work, config, event)
      respond(data.reply, { ok: true })
    } catch {
      respond(data.reply, { ok: false })
    }
  })
  return {
    channel: 'feishu',
    status: () => state,
    available: (route) =>
      worker.threadId !== -1 &&
      route.account === account &&
      config.users.includes(route.user) &&
      (!route.group || !!config.groups?.includes(route.chat)),
    files: !!config.files,
    read: config.inputs
      ? async (route, messageId, signal) => {
          check(
            !route.group && /^om_[\w-]+$/.test(messageId),
            'unsupported_reference',
            '只支持私聊文件',
          )
          return readRequest(
            worker,
            { kind: 'read', user: route.user, chat: route.chat, messageId, limit: maxResourceBytes },
            signal,
          )
        }
      : undefined,
    async post(row, route, abort) {
      abort.throwIfAborted()
      let content: string
      if (row.file) {
        const bytes = deliveryFile(work.db, row)
        const key = await request(worker, { kind: 'upload', name: row.file.name, bytes })
        if (!key) return
        abort.throwIfAborted()
        const current = work.db.get('channelRoutes', route.id)
        if (!current?.enabled || current.revision !== row.epoch) return
        content = JSON.stringify({ file_key: key })
      } else content = JSON.stringify({ text: row.text })
      return request(worker, {
        kind: 'send',
        content,
        uuid: row.id.slice(0, 32),
        file: !!row.file,
        chat: route.chat,
        replyTo: row.message ? String(row.message) : undefined,
        inThread: !!route.topic,
      })
    },
    async close() {
      closed = true
      await worker.terminate()
    },
  }
}
