import { channelText } from './channel/text.ts'
import { outcomeNotice } from '../protocol/outcome.ts'
import { artifactsFor } from './queries.ts'
import { resultEdition, withAdoptions } from './files/adoptions.ts'
import { needsBundle, projectName } from '../protocol/project.ts'
import type {
  ChannelId,
  ChannelConnection,
  Delivery,
  DeliveryPage,
  Destination,
} from '../protocol/channels.ts'
import type { ActionOf, Receipt } from '../protocol/commands.ts'
import type { Turn } from '../protocol/views.ts'
import { Store, digest, stable } from './store.ts'
import { check } from './errors.ts'

export type ChannelRoute = {
  id: string
  channel: ChannelId
  tenant?: string
  group?: boolean
  account: string
  chat: string
  topic?: number | string
  user: string
  label: string
  enabled: boolean
  revision: number
}
export type ReplyWatch = {
  id: string
  routeId: string
  epoch: number
  taskId: string
  message?: number | string
  files: boolean
}
export type Outgoing = Delivery & {
  runAttempt?: number
  epoch: number
  question?: string
  text?: string
  file?: { id: string; name: string; version: number; bundle: boolean }
}
export const inputProblem =
  '无法读取引用资料。请在私聊中引用自己发送的文件或图片，检查机器人权限后重试。'
export type ChannelMaterial = { name: string; bytes: Uint8Array }
export type ChannelService = {
  read: (
    route: ChannelRoute,
    messageId: string,
    signal: AbortSignal,
  ) => Promise<ChannelMaterial | undefined>
  available: (route: ChannelRoute) => boolean
  files: (route: ChannelRoute) => boolean
  connections: () => ChannelConnection[]
}
export function destinations(db: Store, service?: ChannelService) {
  const routes: Destination[] = db.list('channelRoutes', 'ORDER BY touched DESC').map((r) => ({
    id: r.id,
    label: r.label,
    revision: r.revision,
    enabled: r.enabled,
    available: !!service?.available(r),
    files: !!service?.files(r),
  }))
  return {
    configured: !!service,
    connections: service?.connections(),
    routes,
    attention: db.list('outgoing', "AND state IN ('unknown','declined') LIMIT 1").length > 0,
  }
}
export function deliveries(db: Store, before: number, problems: boolean): DeliveryPage {
  check(Number.isSafeInteger(before) && before > 0, 'bad_page', '无效的翻页位置', 400)
  const page = db.rows(
    'outgoing',
    `AND seq<? ${problems ? "AND state IN ('unknown','declined')" : ''} ORDER BY seq DESC LIMIT 31`,
    before,
  )
  return {
    deliveries: page.slice(0, 30).map(({ value: { file, text, epoch, question, ...row } }) => row),
    before: page.length > 30 ? page[29]!.seq : undefined,
  }
}
export function readyRoute(db: Store, id: string, service?: ChannelService) {
  const route = db.require('channelRoutes', id)
  check(route.enabled && service?.available(route), 'offline_channel', '渠道已断开，请先检查原始会话')
  return route
}
/** A receipt for an incoming event is permanent. This watch follows only the corresponding turn. */
export function watchReply(
  db: Store,
  route: ChannelRoute,
  r: Receipt,
  files: boolean,
  message?: number | string,
  reference?: string,
) {
  const id = r.turnId!
  const existing = db.get('replyWatches', id)
  check(!existing || existing.routeId === route.id, 'different_origin', '该工作正在发往另一会话')
  const plan = db.require('plans', id)
  if (!plan.channel)
    db.put(
      'plans',
      { ...plan, channel: { id: route.id, revision: route.revision, reference } },
      r.taskId!,
    )
  db.put(
    'replyWatches',
    {
      id,
      routeId: route.id,
      epoch: route.revision,
      taskId: r.taskId!,
      message,
      files: existing?.files ?? files,
    },
    r.taskId!,
    'watching',
  )
}
export function changeDelivery(
  db: Store,
  row: Outgoing,
  state: Delivery['state'],
  patch: Partial<Outgoing> = {},
) {
  const next = { ...row, ...patch, state, revision: row.revision + 1, updated: Date.now() }
  return db.put('outgoing', next, next.routeId, state)
}

export function manageDelivery(
  db: Store,
  action: ActionOf<'channel.set' | 'delivery.review'>,
  service?: ChannelService,
): Receipt {
  if (action.kind === 'channel.set') {
    const route = db.require('channelRoutes', action.routeId)
    check(route.revision === action.revision, 'changed', '此渠道已更新')
    if (route.enabled === action.enabled) return { entityId: route.id, revision: route.revision }
    if (action.enabled) check(service?.available(route), 'offline', '请先检查渠道配置')
    route.enabled = action.enabled
    route.revision++
    db.put('channelRoutes', route, route.account, route.enabled ? 'on' : 'off')
    if (!route.enabled) {
      db.remove('chatLinks', route.id)
      for (const w of db.list(
        'replyWatches',
        "AND state='watching' AND json_extract(body,'$.routeId')=?",
        route.id,
      ))
        db.remove('replyWatches', w.id)
      for (const row of db.list(
        'outgoing',
        "AND parent=? AND state IN ('pending','declined')",
        route.id,
      ))
        changeDelivery(db, row, 'detached')
      for (const s of db.list(
        'schedules',
        "AND state='on' AND json_extract(body,'$.routeId')=?",
        route.id,
      )) {
        db.put(
          'schedules',
          {
            ...s,
            retryAt: undefined,
            sourceWait: undefined,
            enabled: false,
            next: null,
            revision: s.revision + 1,
          },
          s.agentId,
          'off',
        )
      }
    }
    return { entityId: route.id, revision: route.revision }
  }
  const row = db.require('outgoing', action.deliveryId)
  check(
    row.revision === action.revision && ['declined', 'unknown'].includes(row.state),
    'changed',
    '该次投递已处理',
  )
  let next
  if (action.outcome === 'confirmed') {
    check(row.state === 'unknown', 'not_unknown', '只有回执不明时才能人工确认收到')
    next = changeDelivery(db, row, 'sent', { confirmedByOwner: true })
  } else {
    const route = readyRoute(db, row.routeId, service)
    check(row.epoch === route.revision, 'disconnected', '原始关联已解除，不能恢复投递')
    if (row.kind === 'file') check(service?.files(route), 'disabled', '渠道未开启文件投递')
    if (row.question)
      check(pendingQuestion(db.require('turns', row.turnId), row.question), 'expired', '该问题已结束')
    next = changeDelivery(db, row, 'pending')
  }
  return { entityId: next.id, taskId: next.taskId, revision: next.revision }
}
export function pendingQuestion(turn: Turn, id: string) {
  return turn.status === 'waiting' && turn.requests.some((q) => q.id === id && !q.answer)
}
function content(turn: Turn) {
  switch (turn.status) {
    case 'done':
      return [outcomeNotice(turn), turn.reply || '请回到工作台查看成果。'].filter(Boolean).join('\n\n')
    case 'failed':
      return turn.error === inputProblem ? inputProblem : '执行失败，请回到主机查看。'
    case 'stopped':
    case 'removed':
      return '此工作已停止。'
  }
}
/** Freeze each deliverable once. Subsequent manual edits and retries do not rewrite it. */
export function materialize(db: Store, watch: ReplyWatch) {
  const turn = db.require('turns', watch.id)
  const text = content(turn)
  const question = turn.status === 'waiting' ? turn.requests.find((q) => !q.answer) : undefined
  if (!text && !question) return
  const idFor = (event: string) => digest(stable([watch.routeId, watch.epoch, turn.id, event]))
  if (question && db.get('outgoing', idFor('question/' + question.id))) return
  db.write(() => {
    const put = (
      event: string,
      kind: Delivery['kind'],
      data: Pick<Outgoing, 'file' | 'text' | 'question'>,
    ) => {
      const id = idFor(event)
      if (db.get('outgoing', id)) return
      db.put(
        'outgoing',
        {
          id,
          kind,
          routeId: watch.routeId,
          epoch: watch.epoch,
          revision: 1,
          taskId: turn.taskId,
          turnId: turn.id,
          runAttempt: turn.attempt,
          state: 'pending',
          created: Date.now(),
          updated: Date.now(),
          attempts: 0,
          message: watch.message,
          summary: data.file
            ? data.file.name + ' · v' + data.file.version
            : (data.text ?? '').slice(0, 140),
          ...data,
        },
        watch.routeId,
        'pending',
      )
    }
    for (const old of db.list(
      'outgoing',
      "AND parent=? AND state IN ('pending','declined') AND json_extract(body,'$.turnId')=?",
      watch.routeId,
      turn.id,
    )) {
      if (old.question && !pendingQuestion(turn, old.question)) changeDelivery(db, old, 'detached')
    }
    if (question) {
      put('question/' + question.id, 'question', {
        question: question.id,
        text:
          question.kind === 'question'
            ? [question.title, question.detail].filter(Boolean).join('\n')
            : '请在 CogineWork 主机上确认操作。',
      })
      return
    }
    put('final', 'answer', {
      text: channelText(text!),
    })
    if (watch.files && turn.status === 'done') {
      const arts = withAdoptions(db, turn, artifactsFor(db, turn.taskId, [turn.id])).reverse()
      for (const a of arts) {
        const selected = resultEdition(turn, a)
        if (
          !selected ||
          (turn.expected?.length &&
            !turn.expected.some((f) => f.state === 'verified' && f.artifactId === a.id))
        )
          continue
        if (
          turn.originals?.some(
            (o) => !o.allowCopy && o.stage !== 'accepted' && (!o.artifactId || o.artifactId === a.id),
          )
        )
          continue
        const bundle = needsBundle(a, selected)
        put('file/' + a.id, 'file', {
          file: {
            id: a.id,
            name: projectName(a, selected),
            version: selected.version,
            bundle,
          },
        })
      }
    }
    db.remove('replyWatches', watch.id)
  })
}
