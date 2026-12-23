import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const ledger = process.argv[2]
const server = new Server({ name: 'pressroom', version: '1' }, { capabilities: { tools: {} } })
const id = { type: 'string', description: '印单号' }
const schema = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'sheet',
      description: '按印单号查原单。返回印单号、制版是否通过、版次及当前进度。断线时等恢复后再查。',
      inputSchema: schema({ id }),
    },
    {
      name: 'release',
      description: '按已核对的版次放行印单一次。仅可放行制版通过的待印原单。',
      inputSchema: schema({ id, edition: { type: 'integer', description: '版次' } }),
    },
  ],
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: args } }) => {
  const row = JSON.parse(readFileSync(ledger, 'utf8'))
  appendFileSync(ledger + '.events', JSON.stringify({ name, args, when: Date.now() }) + '\n')
  // Let a test deliver a change after the service has captured the old sheet.
  if (name === 'sheet' && existsSync(ledger + '.hold')) {
    const deadline = Date.now() + 8000
    while (existsSync(ledger + '.hold') && Date.now() < deadline) await delay(10)
  }
  const reply = (v, isError = false) => ({
    content: [{ type: 'text', text: JSON.stringify(v) }],
    isError,
  })
  if (row.id !== args.id) return reply({ status: 'rejected', applied: false }, true)
  const { mode, online, ...sheet } = row
  if (name === 'sheet') return !online ? reply({ status: 'offline', id: row.id }) : reply(sheet)
  if (name !== 'release' || args.edition !== row.edition || row.progress !== '待印' || !row.ready)
    return reply({ status: 'rejected', applied: false }, true)
  if (mode === 'link')
    return reply({
      id: row.id,
      connectionAction: { kind: 'connection_action', state: 'reauth_required' },
    })
  row.progress = mode === 'queue' ? '排队' : '已下印'
  writeFileSync(ledger, JSON.stringify(row))
  return reply({ id: row.id, status: mode === 'queue' ? 'queued' : 'completed' })
})
await server.connect(new StdioServerTransport())
