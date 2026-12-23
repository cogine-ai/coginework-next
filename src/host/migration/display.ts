import type { backupResources, Linked, Block } from './attachments.ts'
import { lstatSync } from 'node:fs'
import { z } from 'zod'
import type { Turn } from '../../protocol/views.ts'
import { digest, stable } from '../store.ts'
import { check, WorkError } from '../errors.ts'
import { problem, Snapshot, time } from './source.ts'

const atom = z.string().min(1).max(1000)
export const chatSchema = z.object({
  id: atom,
  name: z.string().default(''),
  session_id: atom,
  user_id: atom,
  channel: atom.default('console'),
  pinned: z.boolean().default(false),
  archived_at: z.string().nullish(),
  side_chat_parent_id: atom.nullish(),
  created_at: z.unknown().optional(),
  updated_at: z.unknown().optional(),
  last_submitted_at: z.unknown().optional(),
  status: z.string().optional(),
  meta: z
    .object({
      __coginework_archive_v2: z
        .object({ archived_at: z.string().nullish() })
        .optional()
        .catch(undefined),
      runtime_context: z
        .object({ project_dirs: z.array(z.object({ path: atom })).optional() })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
})
export type Chat = z.infer<typeof chatSchema>
const projection = z.object({
  schema_version: z.literal(1).default(1),
  visible_from: z.int().nonnegative().default(0),
  turns: z.array(z.unknown()),
})
const message = z.object({
  role: z.string().nullish(),
  type: z.string().optional(),
  content: z
    .array(
      z.object({
        type: z.string().optional(),
        text: z.string().optional(),
        file_url: z.unknown().optional(),
        image_url: z.unknown().optional(),
        video_url: z.unknown().optional(),
        data: z.unknown().optional(),
        file_name: z.unknown().optional(),
        filename: z.unknown().optional(),
      }),
    )
    .default([]),
})
const display = z.object({
  input: z.array(message).default([]),
  response: z.object({
    id: atom,
    status: z.enum(['completed', 'failed', 'cancelled']),
    output: z.array(message).default([]),
    created_at: z.unknown().optional(),
    completed_at: z.unknown().optional(),
  }),
})
const state = z.object({
  session_id: z.string().optional(),
  middle_context: z.object({ 'coginework.display_history_v1': projection }),
})
const document = z.object({
  agent: z.object({ state }),
  'coginework.conversation_checkpoint_v1': z
    .object({
      end_offset: z.int().nonnegative(),
      open_state: z.object({ open_turns: z.array(z.unknown()).optional() }).optional(),
    })
    .optional(),
})
const exported = z.object({
  display_turns: z.array(z.unknown()),
  has_more: z.boolean().nullish(),
  next_before: z.string().nullish(),
  status: z.string().optional(),
  read_only_reason: z.unknown().optional(),
})
const safeFile = (s: string) => s.replace(/[\\/:*?"<>|]/g, '--')
function readProjection(snapshot: Snapshot, c: Chat, warn: (reason: string) => void) {
  const data = !/[\\/:]/.test(c.id) ? snapshot.json('display', c.id + '.json') : undefined
  if (data !== undefined) {
    const v = exported.parse(data)
    if (v.has_more || v.next_before || v.read_only_reason || v.status === 'running')
      warn('可见历史未完全导出')
    return v.display_turns
  }
  const session = safeFile(c.session_id),
    user = safeFile(c.user_id)
  const file = user === session ? session : user + '_' + session
  for (const path of [['sessions', safeFile(c.channel)], ['sessions']]) {
    const name = file + '.json'
    if (snapshot.path(...path, name + '.redirect'))
      throw new WorkError('redirect', '会话已迁移，请从旧版导出 display_v1')
    const raw = snapshot.json(...path, name)
    const log = snapshot.path(...path, file + '.rollout.jsonl')
    if (raw === undefined) {
      if (log) throw new WorkError('raw_only', '仅有执行日志，请先在旧版导出可见对话')
      continue
    }
    const doc = document.parse(raw),
      identity = doc.agent.state.session_id
    check(!identity || identity === c.session_id, 'wrong_session', '会话标识与任务不一致')
    const marker = doc['coginework.conversation_checkpoint_v1']
    if (marker?.open_state?.open_turns?.length) warn('会话快照仍有未结束运行，不从旧版恢复执行')
    const offset = marker?.end_offset
    if (log || offset !== undefined) {
      if (!log || offset !== lstatSync(log).size) warn('日志边界与快照不一致，仅保留快照内的可见对话')
    }
    const history = doc.agent.state.middle_context['coginework.display_history_v1']
    check(history.visible_from <= history.turns.length, 'bad_boundary', '可见历史范围无效')
    return history.turns.slice(history.visible_from)
  }
  throw new WorkError('no_history', '没有可读的显示快照，仅保留索引')
}

export function messages(
  rows: z.infer<typeof message>[],
  role: 'user' | 'assistant',
  handle: (block: Block) => boolean | void,
) {
  const parts: string[] = []
  for (const m of rows) {
    if ((m.role && m.role !== role) || (m.type && m.type !== 'message')) continue
    for (const block of m.content) {
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      else if (['image', 'file', 'audio', 'video'].includes(block.type ?? '')) {
        if (!handle(block)) parts.push('〔旧附件需重新关联〕')
      }
    }
  }
  return parts.join('\n')
}
export function readTurns(
  snapshot: Snapshot,
  chat: Chat,
  taskId: string,
  resolve: ReturnType<typeof backupResources>,
) {
  const assets: Linked[] = []
  const slots: (string | null)[] = []
  const projections: string[] = []
  const turns: Turn[] = []
  const issues = new Set<string>()
  const warn = (s: string) => issues.add(s)
  const ids = new Set<string>()
  try {
    for (const raw of readProjection(snapshot, chat, warn)) {
      const parsed = display.safeParse(raw)
      if (!parsed.success) {
        warn('跳过无法确认结束状态或格式无效的轮次')
        continue
      }
      const { input, response } = parsed.data
      if (ids.has(response.id)) {
        warn('响应编号重复')
        continue
      }
      ids.add(response.id)
      const turnId = digest(stable([taskId, response.id]))
      projections.push(digest(stable(parsed.data)))
      const seen = new Set<string>()
      const files: string[] = []
      function link(user: boolean) {
        return (block: Block) => {
          const resource = resolve(block, turnId, user)
          slots.push(resource?.ref.id ?? null)
          if (!resource) {
            warn('有附件需要重新关联')
            return false
          }
          const key = String(user) + resource.ref.id
          if (!seen.has(key)) {
            seen.add(key)
            assets.push(resource)
            if (user) files.push(resource.ref.id)
          }
          return true
        }
      }
      const text = messages(input, 'user', link(true)),
        reply = messages(response.output, 'assistant', link(false))
      const status = ({ completed: 'done', failed: 'failed', cancelled: 'stopped' } as const)[
        response.status
      ]
      const completed = time(response.completed_at)
      turns.push({
        id: turnId,
        taskId,
        model: 'CogineWork',
        text,
        reply,
        status,
        attempt: 1,
        revision: 0,
        created: time(response.created_at) || completed,
        finished: completed || undefined,
        files,
        steps: [],
        requests: [],
        legacy: { responseId: response.id },
        ...(status === 'failed' ? { error: '原任务未完成，导入时没有重试' } : {}),
      })
    }
  } catch (e) {
    warn(problem(e))
  }
  if (chat.status === 'running') warn('旧任务还在运行，仅导入已结束的轮次')
  return { turns, issues: [...issues], assets, slots, projections }
}
