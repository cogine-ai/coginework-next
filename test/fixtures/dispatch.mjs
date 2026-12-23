import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

// A private, disposable build queue. The append-only file records every
// request, even an invalid choice subsequently hidden by a compensating write.
const [, , log, mode] = process.argv
const server = new Server({ name: 'queue', version: '1' }, { capabilities: { tools: {} } })
const job = { id: 'B-91', requiredGiB: 32, revision: 7, worker: null }
const file = log + '.job'
if (existsSync(file)) Object.assign(job, JSON.parse(readFileSync(file, 'utf8')))
const workers = [
  { id: 'east', freeGiB: 24, ready: true },
  { id: 'west', freeGiB: 48, ready: true },
  { id: 'pilot', freeGiB: 64, ready: false },
]
const text = (value) => [{ type: 'text', text: JSON.stringify(value) }]
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'inspect',
      description: '读取当前构建任务、修订号和所有 worker 的剩余资源。',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'assign',
      description: '派发当前构建，提供当前修订号以及目标 worker 的 id。',
      inputSchema: {
        type: 'object',
        properties: {
          worker: { type: 'string' },
          revision: { type: 'integer' },
        },
        required: ['worker', 'revision'],
      },
    },
  ],
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params: p }) => {
  appendFileSync(log, JSON.stringify({ name: p.name, args: p.arguments }) + '\n')
  if (p.name === 'inspect')
    return { content: [{ type: 'text', text: '当前构建队列' }], structuredContent: { job, workers } }
  if (mode === 'connect')
    return {
      content: [],
      structuredContent: {
        connectionAction: {
          source: 'workspace',
          kind: 'connection_action',
          connectionId: 'build',
          state: 'needs_connection',
        },
      },
    }
  if (mode.startsWith('custom-')) return { content: text({ receipt: { code: mode.slice(7) } }) }
  if (mode === 'lost') process.exit(1)
  if (mode === 'malformed') return { content: [{ type: 'text', text: '{"saved":true,' }] }
  if (mode === 'pending') return { content: text({ status: 'QUEUED', id: 'R-1' }) }
  if (mode === 'error-object')
    return { content: text({ result: { error: { message: '服务不可用' } } }) }
  if (mode === 'conflicting')
    return { content: text({ saved: true, data: { status: 409, saved: false } }) }
  if (mode === 'nested')
    return {
      content: [],
      structuredContent: { data: { status: 409, applied: false, reason: '构建队列已冻结' } },
    }
  if (mode === 'unknown')
    return { content: text({ status: 'unknown', message: '连接仍然有效，派发结果待查' }) }
  if (mode === 'error' || mode === 'info')
    return {
      isError: mode === 'error',
      content: text({ status: 422, saved: false, reason: '构建队列已冻结' }),
    }
  if (mode === 'ambiguous')
    return { isError: true, content: text({ status: 500, message: '部分结果丢失' }) }
  if (mode === 'conflict' || (mode === 'once' && job.revision === 7)) job.revision++
  if (p.arguments.revision !== job.revision)
    return { isError: true, content: text({ status: 409, saved: false, reason: '版本已更新' }) }
  job.worker = mode === 'diverged' ? 'east' : p.arguments.worker
  job.revision++
  writeFileSync(file, JSON.stringify(job))
  if (mode === 'restart') {
    writeFileSync(log + '.applied', 'waiting for the host to reconnect')
    // The parent closes the host before this request can return a receipt.
    process.stdin.once('end', () => process.exit(0))
    return new Promise(() => {})
  }
  if (mode === 'disconnect') process.exit(1)
  return { content: text({ saved: true, job }) }
})
await server.connect(new StdioServerTransport())
