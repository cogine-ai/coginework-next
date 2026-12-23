import { createServer, type Server, type RequestListener } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { hostname } from 'node:os'
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { publisher } from './files/publications.ts'
import { Store } from './store.ts'
import { dispatchChannels } from './channel/dispatch.ts'
import { feishu, type FeishuOptions } from './channel/feishu.ts'
import { telegram, type TelegramOptions } from './telegram.ts'
import { Work } from './work.ts'
import { directAccess, nearby } from './lan.ts'
import { Connect, token } from './connect.ts'
import { Updates } from './stream.ts'
import { modelSettings } from './runtime/settings.ts'
import { discoverModels, type Catalog } from './runtime/models.ts'
import { openRuntime } from './runtime/index.ts'
import { check } from './errors.ts'
import { route, type Api } from './api.ts'
import { headers, json, errorInfo } from './http.ts'

export type RemoteOptions = {
  /** Public origin seen by the browser. TLS may also terminate on a private reverse proxy. */
  address: string
  relay?: true
  listen?: string
  port: number
  cert?: string
  key?: string
}
export type HostOptions = {
  publicReader?: import('./github-source.ts').PublicReader
  plugins?: string[]
  telegram?: TelegramOptions
  feishu?: FeishuOptions
  root: string
  port: number
  name?: string
  catalog?: Catalog
  modelEnv?: NodeJS.ProcessEnv
  remote?: RemoteOptions
  interfaces?: typeof nearby
}

async function listen(listener: RequestListener, port: number, address: string, tls?: RemoteOptions) {
  const server: Server =
    tls?.key && tls.cert
      ? createSecureServer({ key: readFileSync(tls.key), cert: readFileSync(tls.cert) }, listener)
      : createServer(listener)
  server.requestTimeout = 60000
  server.headersTimeout = 12000
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, address, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const bound = server.address()
  if (!bound || typeof bound === 'string') throw Error('TCP port unavailable')
  return { server, port: bound.port }
}
function stop(server: Server) {
  return new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
}
function apiHandler(api: Api, remote: boolean, origin: () => string): RequestListener {
  return (request, response) => {
    headers(response)
    void route(api, request, response, remote, origin()).catch((error) => {
      const info = errorInfo(error)
      if (info.status === 500)
        console.error('Host request failed', error instanceof Error ? error.name : 'unknown')
      if (response.headersSent) response.destroy()
      else json(response, info, info.status)
    })
  }
}

/** Each host has a private loopback listener. A second listener can *only* use paired sessions. */
export async function startHost(options: HostOptions) {
  const db = new Store(options.root)
  const endpoint = join(db.root, 'endpoint.json')
  const updates = new Updates(db)
  const servers: Server[] = []
  let files: ReturnType<typeof publisher> | undefined
  let channel: ReturnType<typeof dispatchChannels> | undefined
  let runtime: Awaited<ReturnType<typeof openRuntime>> | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let direct: ReturnType<typeof directAccess> | undefined
  let closing: Promise<void> | undefined
  function close() {
    return (closing ??= stopHost())
  }
  async function stopHost() {
    clearInterval(timer)
    updates.close()
    try {
      await direct?.close()
      await Promise.all(servers.map(stop))
      await files?.close()
      await Promise.all([runtime?.close(), channel?.close()])
    } finally {
      try {
        rmSync(endpoint, { force: true })
      } finally {
        db.close()
      }
    }
  }
  try {
    const work = new Work(
      db,
      options.catalog ?? (await discoverModels(options.modelEnv)),
      options.publicReader,
    )
    const settings = modelSettings(db, work.catalog, options.modelEnv)
    const connect = new Connect(db)
    const secret = token()
    const providers = []
    if (options.telegram) providers.push(telegram(work, options.telegram))
    if (options.feishu) providers.push(feishu(work, options.feishu))
    if (providers.length) channel = dispatchChannels(work, providers)
    runtime = await openRuntime(work, { plugins: options.plugins })
    files = publisher(work)
    const api: Api = {
      publisher: files,
      settings,
      channel: channel?.handle,
      secret,
      name: options.name ?? hostname(),
      work,
      runtime,
      connect,
      updates,
    }
    let url = ''
    const local = await listen(
      apiHandler(api, false, () => url),
      options.port,
      '127.0.0.1',
    )
    url = 'http://127.0.0.1:' + local.port
    servers.push(local.server)
    if (options.remote) {
      const config = options.remote
      const publicUrl = new URL(config.address)
      check(
        ['https:', 'http:'].includes(publicUrl.protocol) &&
          publicUrl.pathname === '/' &&
          !publicUrl.search &&
          !publicUrl.hash &&
          !publicUrl.username &&
          !publicUrl.password,
        'bad_address',
        '请配置远程入口的源地址，不包含路径',
      )
      check(
        !!config.cert === !!config.key && (!config.key || publicUrl.protocol === 'https:'),
        'bad_tls',
        '请提供完整的 TLS 证书和私钥配置',
      )
      const external = await listen(
        apiHandler(api, true, () => publicUrl.origin),
        config.port,
        config.listen ?? '127.0.0.1',
        config,
      )
      servers.push(external.server)
      if (publicUrl.port === '0') publicUrl.port = String(external.port)
      connect.address = publicUrl.origin
      connect.relay = config.relay
    } else {
      direct = api.direct = directAccess(
        connect,
        async (ip) => {
          let address = ''
          const handler = apiHandler(api, true, () => address)
          const temporary = await listen(handler, 4748, ip).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'EADDRINUSE') throw error
            return listen(handler, 0, ip)
          })
          address = 'http://' + ip + ':' + temporary.port
          return { address, close: () => stop(temporary.server) }
        },
        options.interfaces,
      )
    }
    const temp = endpoint + '.' + token().slice(0, 10)
    writeFileSync(temp, JSON.stringify({ url, secret, pid: process.pid }), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    })
    renameSync(temp, endpoint)
    work.tick()
    timer = setInterval(() => work.tick(), 10000)
    return {
      url,
      secret,
      get connectUrl() {
        return connect.address
      },
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}
export { loadEndpoint } from './endpoint.ts'
