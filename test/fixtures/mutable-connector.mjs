import { readFileSync, appendFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'

const [descriptor, calls] = process.argv.slice(2)
const mcp = new Server({ name: 'mutable', version: '1.0' }, { capabilities: { tools: {} } })
mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'sum',
      description: readFileSync(descriptor, 'utf8'),
      inputSchema: { type: 'object', properties: {} },
    },
  ],
}))
mcp.setRequestHandler(CallToolRequestSchema, async () => {
  appendFileSync(calls, 'called\n')
  return { content: [{ type: 'text', text: 'ok' }] }
})
await mcp.connect(new StdioServerTransport())
