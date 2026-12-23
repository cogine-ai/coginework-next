import { releaseVersion } from '../version.ts'
import { observe, receiptState } from './observations.ts'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { z } from 'zod'
import { digest, stable, key } from '../store.ts'
import { check, WorkError } from '../errors.ts'

import type { Connector } from '../../protocol/extensions.ts'
export { mcpConfig } from '../../protocol/extensions.ts'
type Listed = Awaited<ReturnType<Client['listTools']>>['tools'][number]
type Connection = { client: Client }
export function argumentsOf(parameters: string) {
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(parameters))
  } catch {
    throw new WorkError('bad_arguments', '工具入参必须是 JSON 对象', 400)
  }
}
const tokenOf = (config: Connector, tool: Listed, epoch?: string) =>
  digest(stable(epoch ? [config, tool, epoch] : [config, tool])).slice(0, 16)

/** Discovery is lazy. A missing executable never blocks the first ordinary conversation. */
export class ConnectorPool {
  private readonly leases = new Map<string, { value: string; epoch: string }>()
  // A discovery hint may restore a previously advertised read after an
  // outage. It is never used to execute one. bind always refreshes tools.
  private listedReads = new Map<string, Map<string, { version: string; contract: string }>>()
  priorRead(id: string, tool: string, version: string) {
    const hint = this.listedReads.get(id)?.get(tool)
    return hint?.version === version ? hint.contract : undefined
  }
  private retiring = new Set<Promise<void>>()
  private clients = new Map<string, Promise<Connection>>()
  private readonly configs = new Map<string, Connector>()
  constructor(servers: Connector[]) {
    this.configure(servers)
  }
  epoch(id: string) {
    return this.leases.get(id)?.epoch
  }
  identity(id: string) {
    return digest(stable([this.config(id), this.epoch(id)])).slice(0, 16)
  }
  private retire(id: string) {
    this.listedReads.delete(id)
    const active = this.clients.get(id)
    this.clients.delete(id)
    if (active) {
      const stop = active
        .then((c) => c.client.close())
        .catch(() => {})
        .finally(() => this.retiring.delete(stop))
      this.retiring.add(stop)
    }
    this.leases.delete(id)
  }
  // The epoch is random, never derived from the secret. Already approved
  // tool versions and already bound closures both become stale on a change.
  authorize(id: string, credential: string | null) {
    const config = this.config(id)
    check(config.transport === 'http' && config.temporary, 'wrong_auth', '此服务未启用临时令牌')
    this.retire(id)
    this.configs.set(id, { ...config })
    if (credential) this.leases.set(id, { value: credential, epoch: key() })
  }
  // Only rotate a session when its own definition changes. Old bindings cannot reach the replacement.
  configure(servers: Connector[]) {
    const next = new Map(servers.filter((s) => s.enabled).map((s) => [s.id, s]))
    for (const [id, prior] of this.configs) {
      if (next.has(id) && stable(next.get(id)) === stable(prior)) {
        next.delete(id)
        continue
      }
      this.configs.delete(id)
      this.retire(id)
    }
    for (const [id, config] of next) this.configs.set(id, config)
  }
  async probe(config: Connector, credential?: string) {
    const { client } = await this.connect(config, credential)
    try {
      const catalog = await this.discover(client, config)
      return catalog.map((t) => ({
        name: t.name,
        description: t.description?.slice(0, 600),
        inputs: Object.keys(t.inputSchema.properties ?? {}).slice(0, 48),
        outputs: Object.keys(t.outputSchema?.properties ?? {}).slice(0, 48),
        version: tokenOf(config, t),
        readOnly: false,
      }))
    } finally {
      await client.close().catch(() => {})
    }
  }
  config(server: string) {
    const config = this.configs.get(server)
    check(config, 'connector_off', '连接器未启用', 404)
    return config
  }
  private async connect(config: Connector, credential?: string) {
    const auth =
      config.transport === 'http'
        ? config.temporary
          ? credential
          : config.tokenEnv
            ? process.env[config.tokenEnv]
            : undefined
        : undefined
    if (config.transport === 'http' && (config.tokenEnv || config.temporary))
      check(auth, 'missing_key', '请先在扩展设置中提供连接器凭据')
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const client = new Client({ name: 'coginework-next', version: releaseVersion })
    const transport =
      config.transport === 'http'
        ? new (
            await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
          ).StreamableHTTPClientTransport(new URL(config.url), {
            requestInit: {
              headers: auth ? { authorization: 'Bearer ' + auth } : {},
              redirect: 'error',
            },
          })
        : new (await import('@modelcontextprotocol/sdk/client/stdio.js')).StdioClientTransport({
            command: config.command,
            args: config.args,
            stderr: 'ignore',
            env: Object.fromEntries(config.env.map((k) => [k, process.env[k] ?? ''])),
          })
    const limit = Math.min(10000, config.timeoutMs)
    const opts = { timeout: limit, maxTotalTimeout: limit, signal: AbortSignal.timeout(limit) }
    try {
      await client.connect(transport, opts)
      return { client }
    } catch {
      await client.close().catch(() => undefined)
      throw new WorkError('connector_unavailable', '连接器无法启动，请检查传输方式和服务地址', 503)
    }
  }
  // Refresh discovery after human approval. Some servers change the definition without advertising notifications.
  private async discover(client: Client, config: Connector) {
    const limit = Math.min(config.timeoutMs, 10000)
    const opts = { timeout: limit, maxTotalTimeout: limit, signal: AbortSignal.timeout(limit) }
    try {
      const catalog: Listed[] = []
      let cursor: string | undefined
      do {
        const page = await client.listTools({ cursor }, opts)
        catalog.push(...page.tools)
        cursor = page.nextCursor
        check(
          catalog.length <= 1000 && (!cursor || page.tools.length > 0),
          'overlong',
          '连接器工具目录过大',
        )
      } while (cursor)
      check(
        new Set(catalog.map((t) => t.name)).size === catalog.length,
        'duplicate_tool',
        '存在同名工具',
      )
      return catalog
    } catch {
      throw new WorkError('connector_unavailable', '无法读取连接器工具目录', 503)
    }
  }
  private connection(id: string) {
    const existing = this.clients.get(id)
    if (existing) return existing
    const pending = this.connect(this.config(id), this.leases.get(id)?.value)
    this.clients.set(id, pending)
    const forget = () => {
      if (this.clients.get(id) === pending) this.clients.delete(id)
    }
    void pending.then(({ client }) => {
      client.onclose = forget
    }, forget)
    return pending
  }
  async list(id: string) {
    const c = this.config(id)
    const { client } = await this.connection(id)
    const catalog = await this.discover(client, c)
    check(this.config(id) === c, 'changed_tool', '连接器有更新，请重试')
    this.listedReads.set(
      id,
      new Map(
        catalog
          .filter((t) => c.readOnly.includes(t.name))
          .map((t) => [
            t.name,
            {
              version: tokenOf(c, t, this.epoch(id)),
              contract: tokenOf(c, t),
            },
          ]),
      ),
    )
    return catalog
      .filter((t) => c.allow.includes(t.name))
      .map((t) => ({
        name: t.name,
        description: t.description?.slice(0, 600),
        input: t.inputSchema,
        version: tokenOf(c, t, this.epoch(id)),
        readOnly: c.readOnly.includes(t.name),
      }))
  }
  async bind(id: string, name: string, version: string, parameters: string, signal?: AbortSignal) {
    const c = this.config(id)
    const { client } = await this.connection(id)
    const catalog = await this.discover(client, c)
    const tool = catalog.find((t) => t.name === name && c.allow.includes(t.name))
    check(this.config(id) === c, 'changed_tool', '连接器有更新，请重试')
    check(
      tool && version === tokenOf(c, tool, this.epoch(id)),
      'changed_tool',
      '工具定义有更新，请重新查询并确认',
    )
    const args = argumentsOf(parameters)
    const readOnly = c.readOnly.includes(name)
    const call = async (parameters: Record<string, unknown>) => {
      check(this.config(id) === c, 'changed_tool', '连接器有更新，请重试')
      const reply = await client
        .callTool({ name, arguments: parameters }, undefined, {
          signal,
          timeout: c.timeoutMs,
          maxTotalTimeout: c.timeoutMs,
          resetTimeoutOnProgress: false,
        })
        .catch((error) => {
          if (!readOnly || signal?.aborted || error instanceof WorkError) throw error
          throw new WorkError('read_unavailable', '只读服务未响应，请恢复连接后查原单。')
        })
      const record = observe(reply)
      if (readOnly)
        check(!reply.isError || record.unavailable, 'tool_error', '外部工具报告错误，请核对执行情况')
      return {
        ...record,
        state: readOnly
          ? undefined
          : receiptState(
              record,
              !!reply.isError,
              c.receipts?.find((r) => r.tool === name),
            ),
      }
    }
    // Only a declared read can reuse discovery for another parameter set.
    return {
      contract: tokenOf(c, tool),
      run: () => call(args),
      args,
      readOnly,
      read: readOnly ? call : undefined,
    }
  }
  async close() {
    await Promise.allSettled([...this.clients.values()].map(async (c) => (await c).client.close()))
    this.clients.clear()
    this.leases.clear()
    await Promise.all(this.retiring)
  }
}
