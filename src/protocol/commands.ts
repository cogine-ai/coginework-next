import { watch } from './watch.ts'
import { guide, mapping } from './method-guide.ts'
import { analysis } from './analysis.ts'
import { targets } from './delivery.ts'
import { timeline } from './cut.ts'
import { skillRef } from './extensions.ts'
import { z } from './schema.ts'
import { shortcuts } from './shortcuts.ts'

/** Stable wire protocol. The host supplies the actor from the authenticated connection. */
export const protocol = 1 as const
export const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)
const text = z.string().trim().min(1).max(64000)
const name = z.string().trim().min(1).max(128)
const rev = z.number().int().nonnegative()
const task = { taskId: id }
const turn = { ...task, turnId: id }
const run = { ...turn, attempt: z.number().int().positive().optional() }
const model = z.string().trim().min(1).max(180)
const files = z.array(id).max(24)
export const requiredOutput = z.enum(targets)
export const preparationFiles = z
  .array(
    z.union([
      z.string().trim().min(1).max(150),
      z.strictObject({
        name: z.string().trim().min(1).max(150),
        from: z.array(z.string().trim().min(1).max(300)).min(1).max(12).optional(),
      }),
    ]),
  )
  .min(1)
  .max(8)
const message = {
  originalId: id.optional(),
  windowId: id.optional(),
  review: z.boolean().optional(),
  required: requiredOutput.optional(),
  text: z.string().max(64000),
  files: files.optional(),
  think: z.boolean().optional(),
  model: model.optional(),
  methodId: id.optional(),
  methodRevision: z.int().positive().optional(),
  skill: skillRef.optional(),
}
const scope = z.enum(['assistant', 'project', 'task'])
const preference = z
  .string()
  .trim()
  .min(1)
  .max(600)
  .regex(/^[^\r\n]+$/)
const condition = z.strictObject({
  id: id.optional(),
  preference,
  scope,
  target: id.optional(),
  expires: z.iso.date().optional(),
})
const profile = {
  name,
  instructions: z.string().max(16000),
  memory: z.string().max(8000),
  conditions: z.array(condition).max(48).optional(),
  color: z.enum(['iris', 'pine', 'clay', 'blue', 'plum']),
  model: model.optional(),
}
const newTask = {
  agentId: id,
  title: name.optional(),
  roots: z.array(id).max(10).optional(),
  ...message,
}
export const actionSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('source.read'),
    taskId: id.optional(),
    url: z.string().trim().min(1).max(2048),
    revision: rev,
  }),
  z.strictObject({ kind: z.literal('source.detach'), ...task, id, revision: rev }),
  z.strictObject({ kind: z.literal('task.start'), ...newTask }),
  z.strictObject({
    kind: z.literal('table.analyze'),
    outputLanguage: z.enum(['en', 'zh-CN']).optional(),
    source: id,
    taskId: id.optional(),
    agentId: id,
    spec: analysis,
  }),
  z.strictObject({ kind: z.literal('task.rerun'), ...turn, ...message }),
  z.strictObject({
    kind: z.literal('task.send'),
    continueFrom: id.optional(),
    ...task,
    ...message,
    whenBusy: z.enum(['queue', 'reject']).optional(),
  }),
  z.strictObject({
    kind: z.literal('task.branch'),
    ...task,
    fromTurn: id.optional(),
    mode: z.enum(['fork', 'aside']),
    title: name.optional(),
  }),
  z.strictObject({
    kind: z.literal('task.update'),
    ...task,
    title: name.optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    model: model.optional(),
  }),
  z.strictObject({ kind: z.literal('task.roots'), ...task, roots: z.array(id).max(10), revision: rev }),
  z.strictObject({ kind: z.literal('artifact.recall'), ...task, publicationId: id, preview: id }),
  z.strictObject({
    kind: z.literal('artifact.publish'),
    ...task,
    artifactId: id,
    version: rev,
    rootId: id,
    path: z.string().min(1).max(2048),
  }),
  z.strictObject({
    kind: z.literal('followup.update'),
    ...task,
    id,
    revision: rev,
    operation: z.enum(['check', 'pause', 'resume', 'dismiss', 'continue', 'finish']),
  }),
  z.strictObject({
    kind: z.literal('followup.event'),
    ...task,
    id,
    server: id,
    subject: id,
    version: z.number().int().positive(),
    type: z.enum(['record.changed', 'connector.online']),
  }),
  z.strictObject({
    kind: z.literal('method.try'),
    ...run,
    requestId: id,
    revision: rev,
    text,
    files: files.optional(),
  }),
  z.strictObject({
    kind: z.literal('method.compare'),
    ...turn,
    revision: rev,
    sample: z.string().trim().min(4).max(1200).optional(),
  }),
  z.strictObject({
    kind: z.literal('method.decide'),
    ...turn,
    revision: rev,
    choice: z.enum(['accept', 'dismiss']),
    comparisonId: id.optional(),
  }),
  z.strictObject({ kind: z.literal('review.retry'), ...turn }),
  z.strictObject({ kind: z.literal('original.commit'), ...turn, sourceId: id, preview: id }),
  z.strictObject({
    kind: z.literal('original.commitGroup'),
    ...turn,
    operation: z.enum(['apply', 'undo']),
    members: z
      .array(z.strictObject({ sourceId: id, preview: id }))
      .min(2)
      .max(32),
  }),
  z.strictObject({ kind: z.literal('original.refresh'), ...turn, sourceId: id, version: rev }),
  z.strictObject({ kind: z.literal('original.accept'), ...turn, sourceId: id, version: rev }),
  z.strictObject({ kind: z.literal('target.dismiss'), ...turn, reference: id }),
  z.strictObject({ kind: z.literal('check.dismiss'), ...turn, reference: id }),
  z.strictObject({
    kind: z.literal('effect.resolve'),
    ...turn,
    effectId: id,
    outcome: z.enum(['confirmed', 'denied']),
    evidence: text,
  }),
  z.strictObject({ kind: z.literal('run.stop'), ...run }),
  z.strictObject({
    kind: z.literal('run.revise'),
    ...run,
    finishReading: z.literal(true).optional(),
    revision: rev,
    required: requiredOutput.nullish(),
    text: z.string().max(64000),
    files: files.optional(),
  }),
  z.strictObject({ kind: z.literal('run.retry'), ...run, model: model.optional() }),
  z.strictObject({ kind: z.literal('queue.hold'), ...turn, revision: rev, held: z.boolean() }),
  z.strictObject({
    kind: z.literal('queue.edit'),
    ...turn,
    required: requiredOutput.nullish(),
    text: z.string().max(64000),
    files: files.optional(),
    revision: rev,
  }),
  z.strictObject({ kind: z.literal('queue.remove'), ...turn, revision: rev.optional() }),
  z.strictObject({ kind: z.literal('queue.send'), ...turn, revision: rev.optional() }),
  z.strictObject({
    kind: z.literal('request.prepare'),
    ...run,
    requestId: id,
    revision: rev,
    text: z.string().trim().min(1).max(1200),
    prepareFiles: preparationFiles.optional(),
  }),
  z.strictObject({
    kind: z.literal('request.respond'),
    ...run,
    requestId: id,
    answer: z.union([
      text,
      z
        .array(z.array(z.string().trim().min(1).max(2000)).min(1).max(9))
        .min(1)
        .max(6),
    ]),
    revision: rev,
  }),
  z.strictObject({
    kind: z.literal('agent.configure'),
    requestId: id,
    ...run,
    agentId: id.optional(),
    revision: rev,
    name,
    instructions: z.string().trim().min(1).max(16000),
  }),
  z.strictObject({ kind: z.literal('agent.save'), ...profile, agentId: id.optional(), revision: rev }),
  z.strictObject({
    kind: z.literal('agent.preference'),
    agentId: id,
    revision: rev,
    ...turn,
    preference,
    scope: scope.optional(),
    rootId: id.optional(),
    expires: z.iso.date().optional(),
    replaces: z.string().trim().min(1).max(600).optional(),
  }),
  z.strictObject({ kind: z.literal('agent.archive'), agentId: id, archived: z.boolean() }),
  z.strictObject({ kind: z.literal('method.import'), agentId: id, guide, bindings: mapping }),
  z.strictObject({
    kind: z.literal('method.example'),
    methodId: id,
    revision: rev,
    model: model.optional(),
  }),
  z.strictObject({ kind: z.literal('method.bind'), methodId: id, revision: rev, bindings: mapping }),
  z.strictObject({
    kind: z.literal('method.save'),
    methodId: id.optional(),
    agentId: id,
    revision: rev,
    name,
    description: z.string().max(600),
    instructions: text,
    enabled: z.boolean(),
    sourceTask: id.optional(),
    fromTable: z
      .strictObject({
        artifactId: id,
        version: z.int().positive(),
        keep: z.array(z.int().min(0).max(3)).max(4),
      })
      .optional(),
    shortcut: z.enum(shortcuts).optional(),
  }),
  z.strictObject({ kind: z.literal('channel.set'), routeId: id, revision: rev, enabled: z.boolean() }),
  z.strictObject({
    kind: z.literal('delivery.review'),
    deliveryId: id,
    revision: rev,
    outcome: z.enum(['confirmed', 'not_received']),
  }),
  z.strictObject({
    kind: z.literal('schedule.save'),
    sampleHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    routeId: id.optional(),
    scheduleId: id.optional(),
    revision: rev,
    name,
    agentId: id,
    methodId: id.optional(),
    methodRevision: z.int().positive().optional(),
    text,
    cron: name.optional(),
    runAt: z.int().positive().max(8640000000000000).optional(),
    source: z
      .strictObject({
        rootId: id,
        path: z.string().min(1).max(2048),
        whenChanged: z.boolean(),
        watch: watch.optional(),
      })
      .optional(),
    timezone: name,
    enabled: z.boolean(),
    model: model.optional(),
  }),
  z.strictObject({ kind: z.literal('schedule.run'), scheduleId: id }),
  z.strictObject({ kind: z.literal('schedule.remove'), scheduleId: id, revision: rev }),
  z.strictObject({ kind: z.literal('cut.export'), ...task, artifactId: id, version: rev }),
  z.strictObject({
    kind: z.literal('cut.edit'),
    ...task,
    artifactId: id,
    version: rev,
    clips: timeline,
  }),
  z.strictObject({
    kind: z.literal('office.export'),
    ...task,
    artifactId: id,
    version: rev,
    format: z.enum(['docx', 'pptx']),
  }),
  z.strictObject({
    kind: z.literal('pdf.fill'),
    ...task,
    source: id,
    base: z.strictObject({ artifactId: id, version: rev }).optional(),
    edits: z
      .array(
        z.strictObject({
          key: z.string().min(1).max(60),
          values: z.array(z.string().max(4096)).min(1).max(100),
        }),
      )
      .min(1)
      .max(100),
  }),
  z.strictObject({
    kind: z.literal('office.save'),
    ...task,
    source: id,
    result: id,
    base: z.strictObject({ artifactId: id, version: rev }).optional(),
  }),
  z.strictObject({
    kind: z.literal('workbook.adjust'),
    ...task,
    artifactId: id,
    version: rev,
    row: z.number().int().min(5).max(20004),
    order: z.string().max(3000),
    gross: z.string().trim().min(1).max(32),
    refund: z.string().trim().min(1).max(32),
  }),
  z.strictObject({
    kind: z.literal('artifact.undo'),
    ...task,
    turnId: id,
    artifactId: id,
    version: rev,
  }),
  z.strictObject({
    kind: z.literal('artifact.edit'),
    ...task,
    asCopy: z.literal(true).optional(),
    artifactId: id,
    version: rev,
    text: z.string().max(600000),
  }),
  z.strictObject({
    kind: z.literal('artifact.resolve'),
    ...task,
    artifactId: id,
    noteId: id,
    version: rev,
    resolved: z.boolean(),
  }),
  z.strictObject({
    kind: z.literal('artifact.note'),
    ...task,
    artifactId: id,
    version: rev,
    anchor: z.string().max(300),
    text,
  }),
  z.strictObject({
    kind: z.literal('goal.set'),
    ...task,
    text: z.string().trim().min(1).max(3000),
    target: z.string().trim().min(1).max(1000),
    automatic: z.boolean().optional(),
    limit: z.number().int().min(1).max(20),
    reviewTokens: z.int().min(1).max(100000000).optional(),
  }),
  z.strictObject({
    kind: z.literal('goal.continue'),
    ...task,
    goalId: id,
    revision: rev,
    automatic: z.boolean().optional(),
    more: z.int().min(1).max(20).optional(),
    text: z.string().trim().max(8000).optional(),
  }),
  z.strictObject({
    kind: z.literal('goal.close'),
    ...task,
    goalId: id,
    revision: rev,
    verdict: z.enum(['accept', 'stop']),
    evidence: z.string().max(2000),
  }),
])

export const commandSchema = z.strictObject({
  commandId: id.min(8),
  spaceId: id,
  generation: rev,
  action: actionSchema,
})
export type Action = z.infer<typeof actionSchema>
export type Command = z.infer<typeof commandSchema>
export type ActionOf<K extends Action['kind']> = Extract<Action, { kind: K }>
export type Receipt = {
  publicationId?: string
  publicationIds?: string[]
  taskId?: string
  turnId?: string
  entityId?: string
  revision?: number
}
/** Receipt lookup is scoped to the caller and the original command content. */
export type Acceptance = { state: 'accepted'; receipt: Receipt } | { state: 'withdrawn' | 'unknown' }
export type Address = Pick<Command, 'spaceId' | 'generation'>
export { envelope, randomId } from './envelope.ts'
