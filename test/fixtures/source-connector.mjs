import { appendFileSync } from 'node:fs'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
const mcp = new Server({ name: 'tracker', version: '1.0' }, { capabilities: { tools: {} } })
mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: ['locate', 'read'].map((name) => ({
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
  })),
}))
mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  appendFileSync(process.argv[2], params.name + '\n')
  const content = [{ type: 'text', text: '{"taskId":"track-91"}' }]
  if (params.name === 'locate') return { content }
  return {
    content,
    structuredContent: {
      taskId: 'track-91',
      body: 'Q'.repeat(15600) + '复核码 K9-417，净额 7,560 元。' + 'T'.repeat(15200),
      comments: [],
      nextCursor: 'page2',
    },
  }
})
await mcp.connect(new StdioServerTransport())
