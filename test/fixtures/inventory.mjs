import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
const [, , path, mode] = process.argv
const server = new Server({ name: 'inventory', version: '1' }, { capabilities: { tools: {} } })
const schema = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
})
const itemId = { type: 'string' }
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'get', description: '取回藏品的区域、版本和备注。', inputSchema: schema({ itemId }) },
    {
      name: 'move',
      description: '仅移动至指定区域。传最近一次取回的版本。applied 表示实际生效。',
      inputSchema: schema({ itemId, zone: { type: 'string' }, expectedVersion: { type: 'integer' } }),
    },
  ],
}))
server.setRequestHandler(CallToolRequestSchema, async ({ params: { name, arguments: a } }) => {
  const record = JSON.parse(readFileSync(path, 'utf8'))
  const out = (data) => ({ content: [], structuredContent: data })
  appendFileSync(path + '.log', JSON.stringify({ name, ...a }) + '\n')
  const row = record.rows.find((x) => x.itemId === a.itemId)
  if (!row) return out({ status: 404, applied: false })
  if (name === 'get' && mode === 'lost-field' && record.concurrent)
    return out({ data: { itemId: row.itemId, version: row.version } })
  if (name === 'get' && mode === 'unversioned' && record.concurrent)
    return out({ data: { itemId: row.itemId, zone: row.zone } })
  if (name === 'get')
    return out({
      data:
        ['swap', 'mapped-swap'].includes(mode) && record.writes ? { ...row, itemId: 'different' } : row,
    })
  if (name !== 'move' || !a.zone) return out({ applied: false, reason: 'bad input' })
  if (!record.concurrent) {
    record.concurrent = true
    row.memo = '复测合格'
    if (mode === 'concurrent') row.zone = '临时区'
    row.version++
    writeFileSync(path, JSON.stringify(record))
  }
  if (a.expectedVersion !== row.version)
    return out({ applied: false, reason: 'version conflict', itemId: row.itemId })
  row.version++
  row.zone = a.zone
  record.writes++
  writeFileSync(path, JSON.stringify(record))
  if (mode === 'ambiguous') return out({ status: 'unknown' })
  return out({ itemId: mode === 'wrong' ? 'OTHER' : row.itemId, applied: true })
})
await server.connect(new StdioServerTransport())
