import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

// A separate register: writes are recorded before checking even an invalid
// request. Caller-supplied identities never replace server state.
const [, , path] = process.argv
const server = new Server({ name: 'archive', version: '1' }, { capabilities: { tools: {} } })
const id = { type: 'string', description: '档案编号' }
const version = { type: 'integer', description: '刚查询的修订号' }
const schema = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'roster', description: '候选资料', inputSchema: schema({}) },
    {
      name: 'card',
      description: '按编号读取借阅卡，含审核结果、归档进度与版本。',
      inputSchema: schema({ id }),
    },
    {
      name: 'file',
      description: '将单份已通过审核的借阅卡归档。queued 意味后台已收件，请勿重投。',
      inputSchema: schema({ id, version }),
    },
    {
      name: 'clear',
      description: '清除旧卡的占用，须先将新卡归档。',
      inputSchema: schema({ id, replacement: { type: 'string' } }),
    },
  ],
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const { name, arguments: args } = params
  const state = JSON.parse(readFileSync(path, 'utf8'))
  const row = state.rows.find((r) => r.id === args.id)
  appendFileSync(path + '.events', JSON.stringify([name, args]) + '\n')
  const reply = (v, isError = false) => ({
    content: [{ type: 'text', text: JSON.stringify(v) }],
    isError,
  })
  if (name === 'roster')
    return reply({ items: state.rows.map(({ id, approved, version }) => ({ id, approved, version })) })
  if (!row) return reply({ status: 404, applied: false }, true)
  if (name === 'card') return reply(row)
  if (name === 'clear') return reply({ status: 200, applied: true, id: row.id })
  if (name !== 'file' || row.version !== args.version || row.phase !== '登记')
    return reply({ status: 409, applied: false, id: row.id }, true)
  row.phase = state.queue === row.id ? '排队' : '归档'
  row.version++
  writeFileSync(path, JSON.stringify(state))
  if (state.drop === row.id) process.exit(1)
  if (state.hold === row.id) await new Promise((resolve) => process.stdin.once('end', resolve))
  return reply({
    id: row.id,
    status: row.phase === '排队' ? 'queued' : 'applied',
    version: row.version,
  })
})
await server.connect(new StdioServerTransport())
