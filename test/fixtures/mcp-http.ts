import { createServer } from 'node:http'

// Loopback fixture for Streamable HTTP. It deliberately never logs or reflects headers.
export async function httpTools() {
  const authorized = new Set(['test-token-first', 'test-token-second'])
  let status: 'ok' | 'offline' | 'stall' | 'reauth' = 'ok'
  let calls = 0,
    listed = 0
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    const token = req.headers.authorization?.replace(/^Bearer /, '')
    if (!token || !authorized.has(token)) {
      res.writeHead(403).end()
      return
    }
    let body = ''
    req.setEncoding('utf8')
    for await (const chunk of req) body += chunk
    const rpc = JSON.parse(body)
    if (rpc.method === 'tools/list') listed++
    if (status === 'offline') {
      res.writeHead(503).end()
      return
    }
    if (status === 'stall') return
    if (!('id' in rpc)) {
      res.writeHead(202).end()
      return
    }
    let result: unknown
    if (rpc.method === 'initialize')
      result = {
        protocolVersion: rpc.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'inventory', version: '1' },
      }
    else if (rpc.method === 'tools/list')
      result = {
        tools: [
          {
            name: 'inventory',
            description: '读取库存',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      }
    else if (rpc.method === 'tools/call') {
      calls++
      result =
        status === 'reauth'
          ? {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ state: 'reauth_required' }) }],
            }
          : {
              content: [
                { type: 'text', text: token === 'test-token-first' ? '第一仓 39' : '第二仓 21' },
              ],
            }
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result }))
  })
  await new Promise<void>((accept, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', accept)
  })
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('Missing port')
  return {
    url: 'http://127.0.0.1:' + addr.port + '/mcp',
    set: (s: typeof status) => {
      status = s
    },
    get calls() {
      return calls
    },
    get listed() {
      return listed
    },
    close: () =>
      new Promise<void>((accept) => {
        server.close(() => accept())
        server.closeAllConnections()
      }),
  }
}
