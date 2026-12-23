import { releaseVersion } from './version.ts'
import { watch, watchLabel } from '../protocol/watch.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { envelope, id, requiredOutput, preparationFiles } from '../protocol/commands.ts'
import type { TaskClient } from '../protocol/client.ts'

const result = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
})
const requestId = id
  .min(8)
  .describe('Reuse this exact key for transport retries, use a new one for new work.')
const review = z
  .boolean()
  .optional()
  .describe(
    'Require a second, read-only model pass against original sources retrieved in this turn. Missing or insufficient evidence leaves the turn unverified.',
  )
export function taskServer(client: TaskClient) {
  const server = new McpServer({ name: 'coginework', version: releaseVersion })
  server.registerTool(
    'preview_watch',
    {
      description:
        'Check a proposed recurring condition against a supplied sample. Returns matched and excluded examples. Does not access local paths, create a schedule, or contact a model.',
      inputSchema: {
        format: z.enum(['csv', 'tsv', 'json']),
        sample: z.string().min(1).max(64000),
        rule: watch.optional(),
      },
    },
    async ({ format, sample, rule }) => {
      const { previewWatch } = await import('./observations.ts')
      return result({
        ...previewWatch('sample.' + format, Buffer.from(sample), rule),
        label: rule && watchLabel(rule),
      })
    },
  )
  server.registerTool(
    'list_tasks',
    {
      description: 'Find tasks shared with this integration by title or conversation text.',
      inputSchema: { query: z.string().optional(), offset: z.number().int().min(0).optional() },
      annotations: { readOnlyHint: true },
    },
    async (a) => result(await client.list(a.query, false, a.offset)),
  )
  server.registerTool(
    'get_task',
    {
      description:
        'Read a bounded page of work, decisions and artifact versions. Inspect outcome.state and remaining for incomplete work. A done turn alone means the reply ended.',
      inputSchema: { taskId: id, before: z.number().int().positive().optional() },
      annotations: { readOnlyHint: true },
    },
    async (a) => {
      const page = await client.item(a.taskId, a.before)
      return result({
        ...page,
        turns: page.turns.map((t) => ({
          ...t,
          text: t.text.slice(0, 6000),
          reply: t.reply.slice(0, 16000),
        })),
      })
    },
  )
  server.registerTool(
    'list_agents',
    {
      description: 'List enabled assistants and available models.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const home = await client.home()
      return result({
        agents: home.agents,
        models: home.models,
        preferred: home.preferred,
      })
    },
  )
  server.registerTool(
    'get_submission',
    {
      description:
        'Look up a command receipt by the original request ID. This never issues or repeats a command.',
      inputSchema: { requestId },
      annotations: { readOnlyHint: true },
    },
    async (a) => result(await client.receipt(a.requestId)),
  )
  server.registerTool(
    'start_task',
    {
      description:
        'Create a new local task. The receipt identifies the accepted turn. Use get_task for the result.',
      inputSchema: {
        requestId,
        text: z.string().min(1),
        agentId: id.default('default'),
        review,
        required: requiredOutput
          .optional()
          .describe('Require a new verified file of this kind to count as completed.'),
        model: z.string().optional(),
      },
    },
    async ({ requestId, ...payload }) =>
      result(
        await client.dispatch(
          envelope(await client.home(), { kind: 'task.start', ...payload }, requestId),
        ),
      ),
  )
  server.registerTool(
    'send_message',
    {
      description:
        'Add a follow-up or resume from the latest turn with continueFrom. An explicit resumption rejects stale turns.',
      inputSchema: {
        requestId,
        text: z.string().min(1),
        taskId: id,
        continueFrom: id.optional(),
        required: requiredOutput.optional(),
        review,
      },
    },
    async ({ requestId, ...payload }) =>
      result(
        await client.dispatch(
          envelope(
            await client.home(),
            { kind: 'task.send', ...payload, whenBusy: 'queue' },
            requestId,
          ),
        ),
      ),
  )
  server.registerTool(
    'stop_turn',
    {
      description: 'Stop exactly the selected turn, keeping follow-ups in the inbox.',
      inputSchema: { requestId, taskId: id, turnId: id, attempt: z.number().int().positive() },
    },
    async ({ requestId, ...payload }) =>
      result(
        await client.dispatch(
          envelope(await client.home(), { kind: 'run.stop', ...payload }, requestId),
        ),
      ),
  )
  server.registerTool(
    'prepare_while_waiting',
    {
      description:
        'Research or prepare independent new drafts while a question stays open. Use prepareFiles for their names and optional source lists. Does not answer it or approve actions.',
      inputSchema: {
        requestId,
        taskId: id,
        turnId: id,
        questionId: id,
        text: z.string().trim().min(1).max(1200),
        prepareFiles: preparationFiles.optional(),
      },
    },
    async (a) => {
      const item = await client.item(a.taskId)
      const turn = item.turns.find((t) => t.id === a.turnId)
      const q = turn?.requests.find((q) => q.id === a.questionId)
      if (!turn || !q || q.kind !== 'question') throw Error('Question not found')
      return result(
        await client.dispatch(
          envelope(
            await client.home(),
            {
              kind: 'request.prepare',
              taskId: a.taskId,
              prepareFiles: a.prepareFiles,
              turnId: a.turnId,
              requestId: q.id,
              attempt: turn.attempt,
              revision: q.revision,
              text: a.text,
            },
            a.requestId,
          ),
        ),
      )
    },
  )
  server.registerTool(
    'answer_question',
    {
      description: 'Answer a pending user question. Cannot grant tool permissions.',
      inputSchema: { requestId, taskId: id, turnId: id, questionId: id, answer: z.string() },
    },
    async (a) => {
      const item = await client.item(a.taskId)
      const turn = item.turns.find((t) => t.id === a.turnId)
      const q = turn?.requests.find((q) => q.id === a.questionId)
      if (!turn || !q || q.kind !== 'question') throw Error('Question not found')
      return result(
        await client.dispatch(
          envelope(
            await client.home(),
            {
              kind: 'request.respond',
              taskId: a.taskId,
              turnId: turn.id,
              attempt: turn.attempt,
              revision: q.revision,
              requestId: q.id,
              answer: a.answer,
            },
            a.requestId,
          ),
        ),
      )
    },
  )
  server.registerTool(
    'read_artifact',
    {
      description: 'Read the text or rows of a committed task artifact.',
      inputSchema: {
        taskId: id,
        artifactId: id,
        version: z.number().int().positive(),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (a) => result(await client.preview(a.taskId, a.artifactId, a.version, a.offset)),
  )
  return server
}
export async function serveMcp(client: TaskClient) {
  const server = taskServer(client)
  await server.connect(new StdioServerTransport())
}
