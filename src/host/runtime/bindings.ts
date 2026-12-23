import { BACKGROUND_CONTEXT as ctx, type Context } from '@earendil-works/chord/context'
import {
  defineDoc,
  defineDocFamily,
  defineSignal,
  type ConversationId,
  type EntryId,
  type SubmissionId,
  type Harness,
  type HookApi,
  type ToolExecutionApi,
  type ConversationCreateOptions,
} from '@earendil-works/pi-durable'
import { obj, str } from '@earendil-works/pi-schema'
import { digest, type Store } from '../store.ts'
import { check } from '../errors.ts'
import type { Job } from '../work.ts'
export { ctx }

// Pi identities stay here. A process can die on either side of create/admit/finish.
const conversations = defineDocFamily<{ cid: ConversationId | null }, null>({
  kind: 'cw.conversations',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({ cid: null }),
  checkpointWhen: () => true,
})
export const admissions = defineDocFamily<
  {
    id: SubmissionId | null
    reviewInput?: string
    previousEntry?: EntryId
    baseline?: {
      input: number
      output: number
      cost: number
      cacheRead?: number
      cacheWrite?: number
      reasoning?: number
    }
  },
  null
>({
  kind: 'cw.inputs',
  version: 1,
  scope: 'session',
  family: true,
  initial: () => ({ id: null }),
  checkpointWhen: () => true,
})
export const binding = defineDoc<Job>({
  kind: 'cw.work',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ taskId: '', turnId: '', attempt: 0 }),
  checkpointWhen: () => true,
})
export const decision = defineSignal({
  name: 'cw.decision',
  version: 1,
  schema: obj({ answer: str() }),
})
export const handleOf = (job: Job) =>
  (job.phase ? job.phase + '_' : job.reviewer ? 'review_' : '') + job.turnId + '_' + job.attempt
export const questionId = (job: Job, piTask: string | number) => digest(handleOf(job) + '/' + piTask)
export async function jobFor(api: HookApi | ToolExecutionApi, context: Context): Promise<Job> {
  const job = await api.snapshot(binding, api.conversationId, context)
  check(job?.turnId, 'unknown_job', '找不到工具对应的工作')
  return job
}

export async function ensureConversation(db: Store, h: Harness, taskId: string) {
  const prior = await h.snapshot(conversations, taskId, ctx)
  if (prior?.cid) {
    const c = await h.conversation(prior.cid, ctx)
    check(c, 'missing_conversation', '原对话不可用，已保留工作记录')
    return c
  }
  const create: ConversationCreateOptions = {
    ownership: { kind: 'ownerless' },
    async init(tx, cid) {
      const slot = await tx.doc(conversations, taskId, null)
      check(!slot.cid, 'duplicate_conversation', '该任务已有关联对话')
      slot.cid = cid
    },
  }
  const link = db.get('branches', taskId)
  if (!link) return h.createConversation(create, ctx)
  const original = await h.snapshot(conversations, link.taskId, ctx)
  const receipt = await h.snapshot(admissions, handleOf(link), ctx)
  check(original?.cid && receipt?.id, 'missing_history', '无法定位分支的历史')
  const parent = await h.conversation(original.cid, ctx)
  const status = await (await h.submission(receipt.id, ctx))?.status(ctx)
  check(parent && status?.status === 'done' && status.answer, 'not_settled', '只能从已完成的对话继续')
  return parent.fork(status.answer, create, ctx)
}
