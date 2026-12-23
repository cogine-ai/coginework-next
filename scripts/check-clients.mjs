// Consume the actual text on the installation's integration screen. No
// substitute process or PATH lookup for a system node, and no clipboard writes.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { Client as Workbench } from '../dist/protocol/client.js'
import { once } from 'node:events'
import { spawn, execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { ClientApp, PROTOCOL_VERSION, ndJsonStream } from '@agentclientprotocol/sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { expect } from '@playwright/test'

async function viaMcp(options, host, out) {
  const mcp = new Client({ name: 'desktop-test', version: '1' })
  try {
    await mcp.connect(new StdioClientTransport(options))
    const tools = await mcp.listTools()
    assert.ok(tools.tools.some((t) => t.name === 'start_task'))
    const query = async (name, args = {}) => {
      const answer = await mcp.callTool({ name, arguments: args })
      assert.ok(!answer.isError)
      return JSON.parse(answer.content[0].text)
    }
    assert.ok((await query('list_agents')).agents.some((a) => a.id === 'default'))
    assert.deepEqual((await query('list_tasks')).tasks, [])
    const prompt = {
      requestId: 'mcp-delivery-0001',
      text: '/笔记 样本核对.docx\n## 来源\n订单号 HL-182，净额为 2350 元。',
      required: 'word',
    }
    const { taskId } = await query('start_task', prompt)
    assert.equal((await query('start_task', prompt)).taskId, taskId)
    await expect
      .poll(async () => (await query('get_task', { taskId })).task.status, { timeout: 12000 })
      .toBe('done')
    const { artifacts, turns } = await query('get_task', { taskId })
    assert.equal(turns.length, 1)
    assert.equal(artifacts.length, 1)
    const delivered = turns[0].verified
    assert.match(delivered.name, /样本核对\.docx$/)
    assert.match(
      (await query('read_artifact', { taskId, artifactId: artifacts[0].id, version: 1 })).text,
      /HL-182/,
    )
    const word = await new Workbench(host.url, host.secret).download(delivered.resourceId)
    writeFileSync(join(out, 'mcp.docx'), word)
    return tools.tools.map((t) => t.name)
  } finally {
    await mcp.close()
  }
}

async function viaAcp(options) {
  const child = spawn(options.command, options.args, {
    env: { ...process.env, ...options.env },
    stdio: 'pipe',
    timeout: 20000,
  })
  const exited = once(child, 'exit')
  let diagnostics = ''
  child.stderr.on('data', (d) => (diagnostics += String(d)))
  try {
    const sdk = new ClientApp({ name: 'desktop-test' })
    const { agent } = sdk.connect(
      ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
    )
    const greeting = await agent.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
    })
    assert.equal(greeting.agentCapabilities?.loadSession, true)
    assert.deepEqual((await agent.request('session/list', {})).sessions, [])
    child.stdin.end()
    const [code] = await exited
    assert.equal(code, 0, diagnostics.slice(-400))
    return greeting.protocolVersion
  } finally {
    if (child.exitCode == null && child.signalCode == null) child.kill()
    await exited
  }
}

export async function checkClients(page, space, host, packaged, out) {
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await click('扩展')
  await page.getByRole('button', { name: /从其他应用使用工作台/ }).click()
  const panel = page.getByRole('dialog', { name: '从其他应用使用工作台' })
  const name = panel.getByLabel('应用标识')
  await name.fill('bad name')
  await expect(panel.getByRole('button', { name: '复制配置' })).toBeDisabled()
  await name.fill('design-studio')
  const read = async (via) => {
    const raw = await panel.getByLabel('启动配置').inputValue()
    assert.ok(!raw.includes(host.secret))
    const value = JSON.parse(raw)
    const options = via === 'mcp' ? value.mcpServers.coginework : value
    assert.deepEqual(options.args.slice(1), [via, '--client', 'design-studio', '--home', space])
    assert.deepEqual(options.env, { ELECTRON_RUN_AS_NODE: '1' })
    return options
  }
  const mcp = await read('mcp')
  await page.screenshot({ path: join(out, 'clients.png'), animations: 'disabled' })
  const mcpTools = await viaMcp(mcp, host, out)
  await click('ACP')
  const acp = await read('acp')
  const acpVersion = await viaAcp(acp)
  let terminal = false
  if (packaged) {
    await click('命令行')
    const text = await panel.getByLabel(/终端命令|PowerShell 命令/).inputValue()
    assert.ok(!text.includes(host.secret))
    const stdout =
      process.platform === 'win32'
        ? execFileSync(
            'powershell.exe',
            ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', text],
            { encoding: 'utf8', timeout: 15000 },
          )
        : execFileSync('/bin/sh', ['-c', text], { encoding: 'utf8', timeout: 15000 })
    assert.equal(JSON.parse(stdout).url, host.url)
    terminal = true
  }
  await click('返回')
  await click('完成')
  return { mcpTools, acpVersion, terminal }
}
