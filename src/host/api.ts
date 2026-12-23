import { watch } from '../protocol/watch.ts'
import { previewWatch } from './observations.ts'
import { guide } from '../protocol/method-guide.ts'
import { sharedMethod } from './sharing.ts'
import { writeMethodDirectory } from './files/method-directory.ts'
import { retryPage } from './runtime/pages.ts'
import { pageProgress } from './files/page-progress.ts'
import { pageWrite, pageResponse } from '../protocol/page.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { findFiles } from './files/find.ts'
import { currentItem, delegated, taskFor } from './delegation.ts'
import type { Home } from '../protocol/views.ts'
import { windowMessage } from '../protocol/window.ts'
import { id, protocol } from '../protocol/commands.ts'
import { claim } from '../protocol/connect.ts'
import { type Actor, localOwner } from './store.ts'
import type { modelSettings } from './runtime/settings.ts'
import type { Work } from './work.ts'
import type { Updates } from './stream.ts'
import type { directAccess } from './lan.ts'
import type { Connect } from './connect.ts'
import type { openRuntime } from './runtime/index.ts'
import { references } from './references.ts'
import { diagnostics } from './diagnostics.ts'
import { usageReport } from './usage.ts'
import { destinations, deliveries } from './channels.ts'
import { activity, missingChanges } from './activity.ts'
import { taskPage, originalTurn, libraryPage } from './queries.ts'
import {
  readResource,
  attach,
  maxResourceBytes,
  connectRoot,
  scanRoot,
  sourceBytes,
  scoped,
  capture,
} from './files/resources.ts'
import { inspectPublication, type publisher } from './files/publications.ts'
import { changes, review, capturePatch } from './files/git.ts'
import { packProject } from './files/projects.ts'
import { preview, pdfPage, locate } from './files/documents.ts'
import { check, WorkError } from './errors.ts'
import { bytes, input, json, projectRoot, serveWeb } from './http.ts'

type ChannelHandler = (req: IncomingMessage, res: ServerResponse, path: string) => Promise<void>
export type Api = {
  publisher: ReturnType<typeof publisher>
  settings: ReturnType<typeof modelSettings>
  work: Work
  runtime: Awaited<ReturnType<typeof openRuntime>>
  updates: Updates
  connect: Connect
  direct?: ReturnType<typeof directAccess>
  name: string
  secret: string
  channel?: ChannelHandler
}
const pathName = z.string().min(1).max(4000)
function pageFor(owner: boolean, ...params: Parameters<typeof taskPage>) {
  const page = taskPage(...params)
  return { ...page, tasks: page.tasks.map((task) => taskFor(owner, task)) }
}
function home(api: Api, actor: Actor, agentId?: string): Home {
  const { work, runtime } = api
  const db = work.db
  const owner = actor.access === 'owner'
  const recent = pageFor(owner, db)
  return {
    protocol,
    ...db.identity,
    name: api.name,
    access: actor.access,
    clientId: actor.subject,
    device: actor.device,
    devicesRevision: owner ? api.connect.revision : undefined,
    cursor: db.cursor,
    canConfigureModels: owner && !api.settings.view().disabled,
    models: work.catalog.list,
    preferred: work.catalog.preferred,
    agents: db
      .list('agents', 'ORDER BY seq')
      .map((agent) =>
        owner
          ? agent
          : { ...agent, conditions: undefined, legacy: undefined, instructions: '', memory: '' },
      ),
    ...recent,
    activity: activity(db),
    recentChanges: owner ? missingChanges(db, recent) : undefined,
    // Keep workspace-wide recency for other consumers. In larger workspaces
    // page the sidebar by assistant *before* applying LIMIT and OFFSET.
    history:
      agentId && recent.hasMore
        ? { agentId, ...pageFor(owner, db, '', false, 60, 0, agentId) }
        : undefined,
    methods: db
      .list('methods', 'ORDER BY touched DESC')
      .map((m) => (owner ? m : { ...m, legacy: undefined, guide: undefined, instructions: '' })),
    channels: owner ? destinations(db, work.channel) : undefined,
    schedules: owner ? db.list('schedules', 'ORDER BY touched DESC') : [],
    roots: db.list('roots', 'ORDER BY touched DESC').map((r) => (owner ? r : { ...r, path: '' })),
    extensions: owner ? runtime.extensions : [],
    remote: owner ? api.connect.address : undefined,
  }
}
function cookie(req: IncomingMessage, key: string) {
  return req.headers.cookie
    ?.split(/;\s*/)
    .find((c) => c.startsWith(key + '='))
    ?.slice(key.length + 1)
}
export async function route(
  api: Api,
  req: IncomingMessage,
  res: ServerResponse,
  remote: boolean,
  origin: string,
) {
  const { work, runtime, connect, updates } = api
  const { db } = work
  const url = new URL(req.url ?? '/', origin)
  const path = url.pathname,
    q = url.searchParams
  const method = req.method
  const get = method === 'GET',
    post = method === 'POST'
  const local = !remote
  const cookieName = local ? 'cw_host_' + new URL(origin).port : 'cw_device_' + db.identity.spaceId
  const bearer = req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]
  const session = bearer ?? cookie(req, cookieName)
  const secure = origin.startsWith('https:') ? '; Secure' : ''
  if (local)
    check(req.headers.host === new URL(origin).host, 'bad_host', '请用主机显示的本地地址打开', 403)
  if (req.headers.origin) check(req.headers.origin === origin, 'origin', '请从工作台发起操作', 403)
  if (!path.startsWith('/api/')) return serveWeb(req, res, path)
  if (api.channel && path.startsWith('/api/channel/')) return api.channel(req, res, path)
  if (post) check(req.headers['x-coginework'] === '1', 'version', '客户端版本不匹配', 400)
  if (post && path === '/api/session') {
    if (local) {
      check(req.headers.origin === origin || bearer === api.secret, 'origin', '仅限本机工作台', 403)
      res.setHeader('set-cookie', cookieName + '=' + api.secret + '; HttpOnly; SameSite=Strict; Path=/')
    }
    return json(res, { local })
  }
  if (remote && path === '/api/pair') {
    if (get) {
      connect.noteCheck(req.headers['x-coginework-check'])
      if (!q.has('wait')) return json(res, connect.status(session))
      const control = new AbortController()
      const cancel = () => control.abort()
      res.once('close', cancel)
      try {
        const next = await connect.waitStatus(session, q.get('wait'), control.signal)
        if (next && !res.destroyed) return json(res, next)
        return
      } finally {
        res.off('close', cancel)
      }
    }
    if (post) {
      const data = claim.parse(await input(req))
      const result = connect.claim(data)
      res.setHeader(
        'set-cookie',
        cookieName +
          '=' +
          data.installation +
          '; Max-Age=7776000; HttpOnly; Path=/; SameSite=Strict' +
          secure,
      )
      return json(res, result)
    }
  }
  const authenticate = () =>
    local ? (session === api.secret ? localOwner : undefined) : connect.authorize(session)
  const actor = authenticate()
  check(actor, 'unauthorized', '请在主机重新配对或连接', 401)
  const owner = actor.access === 'owner'
  const ensureWrite = () => {
    check(actor.access !== 'view', 'read_only', '此设备只能查看', 403)
    check(authenticate(), 'revoked', '当前会话已结束', 401)
  }
  if ((get || post) && path === '/api/page-progress') {
    const page = {
      artifactId: id.parse(q.get('artifactId')),
      version: z.coerce.number().int().positive().parse(q.get('version')),
    }
    const incoming = post ? pageWrite.parse(await input(req)) : undefined
    check(authenticate()?.subject === actor.subject, 'revoked', '当前会话已结束', 401)
    // Readers may only change their own progress, including on view-only devices.
    return json(res, pageProgress(db, actor, page, incoming))
  }
  if (post && path === '/api/window') {
    check(local && owner, 'forbidden', '请在本机工作台连接窗口。', 403)
    const cmd = windowMessage.parse(await input(req))
    const hub = work.windows
    if (cmd.kind === 'attach') return json(res, hub.attach(cmd.target, cmd.label))
    const { lease } = cmd
    if (cmd.kind === 'release') {
      hub.release(lease)
      return json(res, { lease, paused: true })
    }
    if (cmd.kind === 'pause') hub.pause(lease, cmd.paused)
    if (cmd.kind === 'result') hub.resolve(lease, cmd.id, cmd.result)
    if (cmd.kind === 'poll') {
      const cancel = new AbortController()
      res.once('close', () => cancel.abort())
      const request = await hub.poll(lease, cancel.signal)
      if (res.destroyed) return
      return json(res, { lease, request, paused: hub.info(lease).paused })
    }
    return json(res, { lease, paused: hub.info(lease).paused })
  }
  if (post && path === '/api/delegated') {
    check(local && owner && bearer === api.secret, 'forbidden', '仅限本机启动的任务接口', 403)
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const response = await delegated(api, await input(req), controller.signal)
    if (!res.destroyed) return json(res, response)
    return
  }
  if (get && path === '/api/home')
    return json(res, home(api, actor, q.has('agentId') ? id.parse(q.get('agentId')) : undefined))
  if (path === '/api/import' && (post || get)) {
    check(local && owner, 'forbidden', '请在本地主机导入旧版副本', 403)
    if (get) return json(res, db.get('importReceipts', id.parse(q.get('ticket')))?.result ?? null)
    ensureWrite()
    const { importUpload } = await import('./migration/online.ts')
    return json(res, await importUpload(db, req, q, ensureWrite))
  }
  if (get && path === '/api/usage') {
    check(owner, 'forbidden', '请在主机查看用量', 403)
    return json(res, usageReport(db, Number(q.get('days') ?? 7)))
  }
  if (owner && get && path === '/api/deliveries')
    return json(
      res,
      deliveries(db, Number(q.get('before') ?? Number.MAX_SAFE_INTEGER), q.get('problems') === '1'),
    )
  if (owner && get && path === '/api/skills/program') {
    const query = z
      .strictObject({
        id: z.string().min(1).max(64),
        version: z.string().regex(/^[a-f0-9]{16}$/),
        path: z.string().min(1).max(200),
      })
      .parse(Object.fromEntries(q))
    return json(res, { text: runtime.programSource(query) })
  }
  if (owner && get && path === '/api/method-example') {
    return json(
      res,
      sharedMethod(
        db,
        id.parse(q.get('id')),
        z.coerce.number().int().positive().parse(q.get('revision')),
      ),
    )
  }
  if (owner && post && path === '/api/method-directory') {
    const a = z
      .strictObject({
        rootId: id,
        folder: z
          .string()
          .min(1)
          .max(60)
          .regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_ -]*$/u),
        guide,
      })
      .parse(await input(req))
    ensureWrite()
    const directory = scoped(db.require('roots', a.rootId), '')
    return json(res, writeMethodDirectory(join(directory, a.folder), a.guide))
  }
  if (owner && path === '/api/extensions') {
    if (get) return json(res, runtime.extensionView)
    if (post) return json(res, await runtime.manageExtensions(await input(req)))
  }
  if (owner && path === '/api/models') {
    if (get) return json(res, api.settings.view())
    if (post) return json(res, await api.settings.change(await input(req)))
  }
  if (owner && post && path === '/api/models/discover')
    return json(res, await api.settings.probe(await input(req)))
  if (post && path === '/api/page-retry') {
    const ticket = z.strictObject({ turnId: id, id }).parse(await input(req))
    return json(res, await retryPage(work, ticket, actor.subject, ensureWrite))
  }
  if (post && path === '/api/page-trial') {
    const value = pageResponse.parse(await input(req))
    ensureWrite()
    work.trials.complete(actor.subject, value)
    return json(res, { ok: true })
  }
  if (get && path === '/api/events') {
    const taskId = q.get('watch')
    if (taskId && actor.access !== 'view' && q.get('pages') === '1') {
      const off = work.trials.watch({
        taskId,
        reader: actor.subject,
        send: (r) => {
          if (res.destroyed || !authenticate()) return false
          res.write('event: page-trial\ndata: ' + JSON.stringify(r) + '\n\n')
          return true
        },
      })
      res.once('close', off)
    }
    return updates.listen(
      res,
      () => !!authenticate(),
      runtime.live.values(),
      Number(req.headers['last-event-id'] ?? q.get('cursor') ?? 0),
      q.get('watch'),
    )
  }
  if (get && path === '/api/activity') return json(res, activity(db, Number(q.get('offset') ?? 0)))
  if (get && path === '/api/tasks')
    return json(
      res,
      pageFor(
        owner,
        db,
        q.get('q') ?? '',
        q.get('archived') === 'true',
        60,
        Number(q.get('offset') ?? 0),
        q.get('agentId') || undefined,
      ),
    )
  if (get && path === '/api/references') return json(res, references(db, id.parse(q.get('task'))))
  if (get && path === '/api/snapshot') {
    check(owner, 'forbidden', '请在主机读取独立副本', 403)
    return json(res, db.require('snapshots', id.parse(q.get('id'))))
  }
  if (get && path === '/api/diagnostics') {
    check(owner, 'forbidden', '请在主机查看运行记录', 403)
    return json(res, diagnostics(db, id.parse(q.get('task')), id.parse(q.get('turn'))))
  }
  if (get && path === '/api/turn')
    return json(res, originalTurn(db, id.parse(q.get('task')), id.parse(q.get('id'))))
  if (get && path === '/api/library')
    return json(
      res,
      libraryPage(
        db,
        id.parse(q.get('task')),
        z.enum(['files', 'results']).parse(q.get('category')),
        Number(q.get('before') ?? Number.MAX_SAFE_INTEGER),
      ),
    )
  if (get && path === '/api/artifact') {
    const artifact = db.require('artifacts', id.parse(q.get('id')))
    check(artifact.taskId === id.parse(q.get('task')), 'missing', '未找到成果', 404)
    return json(res, artifact)
  }
  if (get && path.startsWith('/api/materials/')) {
    const taskId = id.parse(path.slice('/api/materials/'.length))
    const refs = db.list(
      'links',
      "AND parent=? AND state!='result' ORDER BY seq DESC LIMIT 250",
      taskId,
    )
    return json(
      res,
      db.list(
        'resources',
        'AND id IN (SELECT value FROM json_each(?)) ORDER BY seq DESC',
        JSON.stringify(refs.map((r) => r.resourceId)),
      ),
    )
  }
  if (get && path.startsWith('/api/tasks/')) {
    const taskId = id.parse(path.slice('/api/tasks/'.length))
    return json(
      res,
      currentItem(api, owner, taskId, q.has('before') ? Number(q.get('before')) : undefined),
    )
  }
  if (post && (path === '/api/command/receipt' || path === '/api/command/withdraw')) {
    const cmd = await input(req)
    ensureWrite()
    return json(res, db.reconcile(actor, cmd, path === '/api/command/withdraw'))
  }
  if (post && path === '/api/command') {
    const cmd = await input(req)
    ensureWrite()
    const receipt = await work.execute(actor, cmd, ensureWrite)
    if (receipt.publicationId) await api.publisher.settle(receipt.publicationId)
    return json(res, receipt)
  }
  if (get && path === '/api/original') {
    check(owner, 'forbidden', '请在主机上核对目录原件。', 403)
    return json(
      res,
      work.previewOriginal(
        id.parse(q.get('taskId')),
        id.parse(q.get('turnId')),
        id.parse(q.get('sourceId')),
      ),
    )
  }
  if (get && path === '/api/publications') {
    check(owner, 'forbidden', '请在主机检查交付记录', 403)
    if (q.has('id')) return json(res, await inspectPublication(db, id.parse(q.get('id'))))
    return json(
      res,
      db.list('publications', 'AND parent=? ORDER BY seq DESC LIMIT 30', id.parse(q.get('artifactId'))),
    )
  }
  if (path === '/api/changes' && (get || post)) {
    check(owner, 'forbidden', '请从主机查看工作目录改动', 403)
    const side = z.enum(['index', 'working', 'new'])
    if (get) {
      const root = id.parse(q.get('rootId'))
      if (!q.has('path')) return json(res, await changes(db, root))
      return json(res, await review(db, root, pathName.parse(q.get('path')), side.parse(q.get('side'))))
    }
    const data = z.strictObject({ rootId: id, path: pathName, side, hash: id }).parse(await input(req))
    ensureWrite()
    return json(res, await capturePatch(db, data.rootId, data.path, data.side, data.hash))
  }
  if (get && path === '/api/files/find') {
    check(owner, 'forbidden', '请从主机查找本地文件', 403)
    const roots = z.array(id).min(1).max(10).parse(q.getAll('rootId'))
    const text = z
      .string()
      .max(120)
      .parse(q.get('q') ?? '')
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const result = await findFiles(db, roots, text, controller.signal)
    if (!res.destroyed) return json(res, result)
    return
  }
  if (get && path === '/api/files') {
    check(owner, 'forbidden', '请从主机添加本地文件', 403)
    return json(
      res,
      scanRoot(
        db,
        id.parse(q.get('rootId')),
        q.get('folder') ?? '',
        q.get('q') ?? '',
        q.get('cursor') ?? undefined,
      ),
    )
  }
  if (post && path === '/api/roots') {
    check(owner, 'forbidden', '请从主机选择工作目录', 403)
    const data = z.strictObject({ path: pathName }).parse(await input(req))
    return json(res, connectRoot(db, data.path))
  }
  if (post && path === '/api/watch-preview') {
    check(owner, 'forbidden', '请在主机上确认观测样本。', 403)
    const data = z
      .strictObject({ rootId: id, path: pathName, watch: watch.optional() })
      .parse(await input(req))
    return json(
      res,
      previewWatch(data.path, sourceBytes(db, data.rootId, data.path, 5000000), data.watch),
    )
  }
  if (post && path === '/api/capture') {
    check(owner, 'forbidden', '请从主机添加本地文件', 403)
    const data = z.strictObject({ rootId: id, path: pathName }).parse(await input(req))
    return json(res, capture(db, data.rootId, data.path))
  }
  if (post && path === '/api/resources') {
    ensureWrite()
    const data = await bytes(req, maxResourceBytes)
    ensureWrite()
    return json(res, attach(db, pathName.parse(q.get('name')), data))
  }
  if (post && path === '/api/sample') {
    ensureWrite()
    return json(
      res,
      attach(db, '订单明细.csv', readFileSync(join(projectRoot, 'examples/materials/orders.csv'))),
    )
  }
  if (get && path === '/api/bundle') {
    const artifact = db.require('artifacts', id.parse(q.get('artifactId')))
    const data = packProject(db, artifact.id, Number(q.get('version')))
    res.writeHead(200, {
      'content-type': 'application/zip',
      'content-length': data.length,
      'content-disposition':
        "attachment; filename*=UTF-8''" +
        encodeURIComponent(artifact.name.replace(/\.json$/, '.zip')).replace(
          /['()*]/g,
          (c) => '%' + c.charCodeAt(0).toString(16),
        ),
    })
    res.end(data)
    return
  }
  if (get && path.startsWith('/api/resources/')) {
    const file = db.require('resources', id.parse(path.slice('/api/resources/'.length)))
    if (q.has('query') || q.has('cell')) {
      const result = await locate(db, file, {
        query: q.get('query') ?? undefined,
        cell: q.get('cell') ?? undefined,
        sheet: q.get('sheet') ?? undefined,
        offset: Number(q.get('offset') ?? 0),
      })
      check(authenticate(), 'revoked', '当前会话已结束', 401)
      return json(res, result)
    }
    if (q.has('pdfPage')) {
      const result = await pdfPage(db, file, Number(q.get('pdfPage')))
      check(authenticate(), 'revoked', '当前会话已结束', 401)
      return json(res, result)
    }
    if (q.has('preview')) {
      const result = await preview(
        db,
        file,
        Number(q.get('offset') ?? 0),
        undefined,
        q.get('sheet') ?? undefined,
      )
      check(authenticate(), 'revoked', '当前会话已结束', 401)
      return json(res, result)
    }
    const video = file.mime.startsWith('video/')
    const inline = q.has('inline') && (file.mime.startsWith('image/') || video)
    const data = readResource(db, file)
    if (inline && video) {
      res.setHeader('accept-ranges', 'bytes')
      const range = req.headers.range
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range)
        const start = match?.[1] ? Number(match[1]) : Math.max(0, data.length - Number(match?.[2]))
        const end =
          match?.[1] && match[2] ? Math.min(data.length - 1, Number(match[2])) : data.length - 1
        if (!match || !Number.isSafeInteger(start) || start > end) {
          res.writeHead(416, { 'content-range': 'bytes */' + data.length })
          res.end()
          return
        }
        res.writeHead(206, {
          'content-type': file.mime,
          'content-range': 'bytes ' + start + '-' + end + '/' + data.length,
          'content-length': end - start + 1,
        })
        res.end(data.subarray(start, end + 1))
        return
      }
    }
    res.writeHead(200, {
      'content-type': inline ? file.mime : 'application/octet-stream',
      'content-length': data.length,
      'content-disposition':
        (inline ? 'inline' : 'attachment') +
        "; filename*=UTF-8''" +
        encodeURIComponent(file.name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
    })
    res.end(data)
    return
  }
  if (owner && get && path === '/api/legacy-guide') {
    const agent = id.parse(q.get('agent'))
    return json(res, { text: db.require('guides', agent).text })
  }
  if (owner && get && path === '/api/profiles') {
    const agent = id.parse(q.get('agent'))
    return json(res, db.list('profiles', 'AND parent=? ORDER BY seq DESC LIMIT 40', agent))
  }
  if (owner && get && path === '/api/preferences') {
    const agent = id.parse(q.get('agent'))
    return json(res, db.list('preferences', 'AND parent=? ORDER BY seq DESC LIMIT 40', agent))
  }
  if (owner && get && /^\/api\/methods\/[^/]+\/versions$/.test(path)) {
    const methodId = id.parse(path.split('/')[3])
    if (q.has('revision')) {
      const revision = z.coerce.number().int().positive().parse(q.get('revision'))
      const version = db.require('versions', methodId + '_' + revision)
      return json(res, [{ ...version, id: methodId }])
    }
    return json(
      res,
      db
        .list('versions', 'AND parent=? ORDER BY seq DESC', methodId)
        .map((m) => ({ ...m, id: methodId })),
    )
  }
  if (owner && post && path === '/api/connect/check') {
    await input(req)
    return json(res, await connect.checkRoute())
  }
  if (owner && post && path === '/api/connect/lan') {
    check(api.direct, 'fixed_origin', '主机已有固定的远程入口')
    const { address } = z.strictObject({ address: z.ipv4().nullable() }).parse(await input(req))
    await api.direct.select(address)
    return json(res, { ...connect.list(), ...api.direct.info() })
  }
  if (owner && path === '/api/connect') {
    if (get) return json(res, { ...connect.list(), ...api.direct?.info() })
    if (post) {
      const result = connect.manage(await input(req), runtime.extensions)
      return json(res, 'devices' in result ? { ...result, ...api.direct?.info() } : result)
    }
  }
  throw new WorkError('missing', '没有这个入口', 404)
}
