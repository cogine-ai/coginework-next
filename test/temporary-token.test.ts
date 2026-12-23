import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { httpTools } from './fixtures/mcp-http.ts'
import { ConnectorPool, mcpConfig } from '../src/host/extensions/mcp.ts'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { temp } from './helpers.ts'
function config(url: string) {
  return mcpConfig.parse({
    id: 'warehouse',
    enabled: true,
    transport: 'http',
    url,
    temporary: true,
    allow: ['inventory'],
    description: '核对仓库库存',
    timeoutMs: 500,
  })
}
test('a temporary MCP credential does not survive disable, reconfiguration or a process restart', async (t) => {
  const root = temp(t)
  const tools = await httpTools()
  const options = { root, port: 0, modelEnv: { CW_OFFLINE: '1' } }
  let host = await startHost(options)
  t.after(async () => {
    await host.close()
    await tools.close()
  })
  let api = new Client(host.url, host.secret)
  const cfg = config(tools.url)
  const credential = 'test-token-first'
  const probe = await api.manageExtensions({ kind: 'probe', config: cfg, credential })
  assert.equal(probe.tools![0]?.name, 'inventory')
  const active = await api.manageExtensions({
    kind: 'connector',
    revision: probe.revision,
    config: cfg,
    credential,
  })
  const slot = active.entries[0]!
  assert.ok(slot.temporary?.active)
  assert.equal(slot.temporary.address, new URL(tools.url).origin)
  assert.doesNotMatch(JSON.stringify([probe, active, await api.home()]), /test-token/)
  const off = await api.manageExtensions({
    kind: 'toggle',
    revision: active.revision,
    id: cfg.id,
    source: 'mcp',
    enabled: false,
  })
  const on = await api.manageExtensions({
    kind: 'toggle',
    revision: off.revision,
    id: cfg.id,
    source: 'mcp',
    enabled: true,
  })
  assert.equal(on.entries[0]?.temporary?.active, false)
  await assert.rejects(api.manageExtensions({ kind: 'list', id: cfg.id }), /凭据/)
  const renewed = await api.manageExtensions({
    kind: 'credential',
    revision: on.revision,
    id: cfg.id,
    credential,
  })
  assert.notEqual(renewed.revision, active.revision)
  await assert.rejects(
    api.manageExtensions({
      kind: 'credential',
      id: cfg.id,
      revision: active.revision,
      credential: null,
    }),
    /变更/,
  )
  assert.equal((await api.manageExtensions({ kind: 'list', id: cfg.id })).tools?.length, 1)
  await host.close()
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile())
      assert.ok(!readFileSync(join(entry.parentPath, entry.name)).includes(credential), entry.name)
  }
  host = await startHost(options)
  api = new Client(host.url, host.secret)
  assert.equal((await api.extensions()).entries[0]?.temporary?.active, false)
  await assert.rejects(api.manageExtensions({ kind: 'list', id: cfg.id }), /凭据/)
})
test('rotating the lease invalidates tool versions and pending bindings, one stalled server does not block another connector', async (t) => {
  const tools = await httpTools()
  const cfg = config(tools.url)
  const pool = new ConnectorPool([
    cfg,
    mcpConfig.parse({
      id: 'math',
      enabled: true,
      description: '加法',
      allow: ['sum'],
      transport: 'stdio',
      command: process.execPath,
      args: [resolve('examples/connector.mjs')],
    }),
  ])
  t.after(async () => {
    await pool.close()
    await tools.close()
  })
  pool.authorize(cfg.id, 'test-token-first')
  const version = (await pool.list(cfg.id))[0]!.version
  const before = await pool.bind(cfg.id, 'inventory', version, '{}')
  pool.authorize(cfg.id, 'test-token-second')
  await assert.rejects(before.run(), /更新/)
  await assert.rejects(pool.bind(cfg.id, 'inventory', version, '{}'), /更新/)
  assert.equal(tools.calls, 0)
  const changed = (await pool.list(cfg.id))[0]!.version
  const current = await pool.bind(cfg.id, 'inventory', changed, '{}')
  assert.match(JSON.stringify(await current.run()), /第二仓 21/)
  const count = tools.listed
  tools.set('stall')
  const hanging = assert.rejects(pool.list(cfg.id), /无法读取/)
  assert.equal((await pool.list('math'))[0]?.name, 'sum')
  await hanging
  assert.ok(tools.listed > count)
  tools.set('ok')
  assert.equal((await pool.list(cfg.id))[0]?.name, 'inventory')
  pool.authorize(cfg.id, null)
  await assert.rejects(current.run(), /更新/)
  await assert.rejects(pool.list(cfg.id), /凭据/)
  assert.equal(tools.calls, 1)
})
