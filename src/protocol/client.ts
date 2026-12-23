import type { Translations } from './language.ts'
import type { PageAddress, PageProgress, PageResponse, PageWrite } from './page.ts'
import type { ExtensionAction, ExtensionView } from './extensions.ts'
import type { Acceptance, Command, Receipt } from './commands.ts'
import type {
  Publication,
  Artifact,
  Turn,
  PublicationCheck,
  Home,
  Item,
  Resource,
  Root,
  TaskHit,
  Method,
} from './views.ts'
import type { ModelSettings, Configure, Probe } from './models.ts'
import type { Admin, Claim, ConnectView, Device, Invitation, PairStatus } from './connect.ts'

export type Directory = {
  total?: number
  next?: string
  files: { name: string; rootId: string; path: string; folder: boolean }[]
  more: boolean
}
import type { Preview, MatchPage, CellPage } from './material.ts'
export type { Preview } from './material.ts'
const bounded = (signal?: AbortSignal) =>
  signal && AbortSignal.any([signal, AbortSignal.timeout(30000)])
export class RemoteError extends Error {
  readonly code: string
  readonly status: number
  readonly translations?: Translations<{ message: string }>
  constructor(
    status: number,
    code: string,
    message: string,
    translations?: Translations<{ message: string }>,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.translations = translations
  }
}
export type TaskClient = ReturnType<Client['delegate']>
export class Client {
  readonly url: string
  private readonly bearer?: string
  constructor(url = '', bearer?: string) {
    this.url = url.replace(/\/$/, '')
    this.bearer = bearer
  }
  private async request(path: string, init: RequestInit = {}) {
    const headers = new Headers(init.headers)
    headers.set('x-coginework', '1')
    if (this.bearer) headers.set('authorization', 'Bearer ' + this.bearer)
    const response = await fetch(this.url + path, {
      ...init,
      headers,
      redirect: 'error',
      cache: 'no-store',
      credentials: 'same-origin',
      signal: init.signal ?? AbortSignal.timeout(30000),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null)
      throw new RemoteError(
        response.status,
        body?.code ?? 'http_error',
        body?.message ?? '主机暂时无法完成操作',
        body?.translations ??
          (body?.message
            ? undefined
            : { en: { message: 'The host can’t complete this action right now.' } }),
      )
    }
    return response
  }
  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return (await this.request(path, { signal })).json()
  }
  private async post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return (
      await this.request(path, {
        method: 'POST',
        body: JSON.stringify(body),
        signal,
        headers: { 'content-type': 'application/json' },
      })
    ).json()
  }
  window(message: import('./window.ts').WindowMessage, signal?: AbortSignal) {
    return this.post<import('./window.ts').WindowResponse>('/api/window', message, signal)
  }
  delegate(scope: import('./delegation.ts').Delegation) {
    const invoke = <T>(call: import('./delegation.ts').DelegatedCall, signal?: AbortSignal) =>
      this.post<T>('/api/delegated', { scope, call }, signal)
    return {
      home: () => invoke<import('./delegation.ts').DirectoryInfo>({ op: 'home' }),
      list: (q = '', archived = false, offset = 0) =>
        invoke<{ tasks: TaskHit[]; hasMore: boolean }>({ op: 'list', q, archived, offset }),
      item: (taskId: string, before?: number) => invoke<Item>({ op: 'item', taskId, before }),
      receipt: (requestId: string) => invoke<Acceptance>({ op: 'receipt', requestId }),
      dispatch: (command: Command, sessionId?: string) =>
        invoke<Receipt>({ op: 'command', command, sessionId }),
      session: (cwd: string, sessionId?: string) =>
        invoke<import('./delegation.ts').EditorSession>({ op: 'session', cwd, sessionId }),
      sessions: (cwd?: string, before?: number) =>
        invoke<import('./delegation.ts').EditorSessions>({ op: 'sessions', cwd, before }),
      progress: (taskId: string, turnId: string, token?: string, signal?: AbortSignal) =>
        invoke<import('./delegation.ts').TurnProgress>(
          { op: 'progress', taskId, turnId, token },
          signal,
        ),
      preview: (taskId: string, artifactId: string, version: number, offset = 0) =>
        invoke<Preview>({ op: 'preview', taskId, artifactId, version, offset }),
    }
  }
  async importBackup(file: Blob, identity: import('./import.ts').OriginLabel, ticket?: string) {
    const query = new URLSearchParams({
      source: identity.source,
      space: identity.space,
      memory: identity.withMemory ? '1' : '0',
      ...(ticket ? { ticket } : {}),
    })
    const response = await this.request('/api/import?' + query, {
      method: 'POST',
      body: file,
      signal: AbortSignal.timeout(180000),
    })
    return (await response.json()) as import('./import.ts').ImportPreview
  }
  importResult(ticket: string) {
    return this.get<import('./import.ts').ImportPreview | null>(
      '/api/import?ticket=' + encodeURIComponent(ticket),
    )
  }
  usage(days = 7, signal?: AbortSignal) {
    return this.get<import('./usage.ts').UsageReport>('/api/usage?days=' + days, signal)
  }
  session() {
    return this.post<{ local: boolean }>('/api/session', {})
  }
  deliveries(before?: number, problems = false, signal?: AbortSignal) {
    return this.get<import('./channels.ts').DeliveryPage>(
      '/api/deliveries?problems=' + (problems ? '1' : '0') + (before ? '&before=' + before : ''),
      signal,
    )
  }
  home(signal?: AbortSignal, agentId?: string) {
    return this.get<Home>(
      '/api/home' + (agentId ? '?agentId=' + encodeURIComponent(agentId) : ''),
      signal,
    )
  }
  activity(offset = 0, signal?: AbortSignal) {
    return this.get<import('./activity.ts').ActivityPage>(
      '/api/activity?offset=' + offset,
      bounded(signal),
    )
  }
  list(q = '', archived = false, offset = 0, agentId = '', signal?: AbortSignal) {
    return this.get<{ tasks: TaskHit[]; hasMore: boolean }>(
      '/api/tasks?' +
        new URLSearchParams({ q, archived: String(archived), offset: String(offset), agentId }),
      signal,
    )
  }
  item(id: string, before?: number, signal?: AbortSignal) {
    return this.get<Item>(
      '/api/tasks/' + encodeURIComponent(id) + (before ? '?before=' + before : ''),
      signal,
    )
  }
  reconcile(cmd: Command, withdraw = false) {
    return this.post<Acceptance>(withdraw ? '/api/command/withdraw' : '/api/command/receipt', cmd)
  }
  dispatch(cmd: Command) {
    return this.post<Receipt>('/api/command', cmd)
  }
  async upload(name: string, bytes: Blob | Uint8Array) {
    const body = bytes instanceof Blob ? bytes : new Blob([new Uint8Array(bytes)])
    return (
      await this.request('/api/resources?name=' + encodeURIComponent(name), { method: 'POST', body })
    ).json() as Promise<Resource>
  }
  previewOriginal(taskId: string, turnId: string, sourceId: string, signal?: AbortSignal) {
    return this.get<import('./views.ts').OriginalPreview>(
      '/api/original?' + new URLSearchParams({ taskId, turnId, sourceId }),
      signal,
    )
  }
  publications(artifactId: string, signal?: AbortSignal) {
    return this.get<Publication[]>('/api/publications?' + new URLSearchParams({ artifactId }), signal)
  }
  publication(id: string, signal?: AbortSignal) {
    return this.get<PublicationCheck>('/api/publications?' + new URLSearchParams({ id }), signal)
  }
  changes(rootId: string, signal?: AbortSignal) {
    return this.get<import('./changes.ts').Changes>(
      '/api/changes?' + new URLSearchParams({ rootId }),
      signal,
    )
  }
  review(rootId: string, item: import('./changes.ts').Change, signal?: AbortSignal) {
    return this.get<import('./changes.ts').Patch>(
      '/api/changes?' + new URLSearchParams({ rootId, path: item.path, side: item.side }),
      signal,
    )
  }
  capturePatch(
    rootId: string,
    { path, side, hash }: import('./changes.ts').Patch,
    signal?: AbortSignal,
  ) {
    return this.post<Resource>('/api/changes', { rootId, path, side, hash }, bounded(signal))
  }
  sample() {
    return this.post<Resource>('/api/sample', {})
  }
  bundle(artifactId: string, version: number) {
    return '/api/bundle?' + new URLSearchParams({ artifactId, version: String(version) })
  }
  async downloadBundle(artifactId: string, version: number) {
    return new Uint8Array(await (await this.request(this.bundle(artifactId, version))).arrayBuffer())
  }
  asset(id: string, inline = false) {
    return '/api/resources/' + encodeURIComponent(id) + (inline ? '?inline=1' : '')
  }
  retryPage(turnId: string, id: string) {
    return this.post<import('./page.ts').PageTrial>('/api/page-retry', { turnId, id })
  }
  methodExample(id: string, revision: number) {
    return this.get<import('./method-guide.ts').Guide>(
      '/api/method-example?' + new URLSearchParams({ id, revision: String(revision) }),
    )
  }
  exportMethod(rootId: string, folder: string, guide: import('./method-guide.ts').Guide) {
    return this.post<{ root: string; files: { path: string; size: number; hash: string }[] }>(
      '/api/method-directory',
      { rootId, folder, guide },
    )
  }
  pageTrial(result: PageResponse) {
    return this.post<{ ok: true }>('/api/page-trial', result)
  }
  pageProgress(page: PageAddress, update?: PageWrite, signal?: AbortSignal) {
    const path =
      '/api/page-progress?' +
      new URLSearchParams({ artifactId: page.artifactId, version: String(page.version) })
    if (!update) return this.get<PageProgress>(path, signal)
    const body = JSON.stringify(update)
    return this.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      keepalive: new TextEncoder().encode(body).length < 60000,
      signal,
    }).then((r) => r.json() as Promise<PageProgress>)
  }
  async download(id: string, signal?: AbortSignal) {
    return new Uint8Array(await (await this.request(this.asset(id), { signal })).arrayBuffer())
  }
  pdfPage(id: string, page: number, signal?: AbortSignal) {
    return this.get<import('./pdf.ts').PdfPage>(this.asset(id) + '?pdfPage=' + page, signal)
  }
  findInFile(id: string, query: string, offset = 0, signal?: AbortSignal, sheet?: string) {
    const params = new URLSearchParams({ query, offset: String(offset) })
    if (sheet !== undefined) params.set('sheet', sheet)
    return this.get<MatchPage>(this.asset(id) + '?' + params, bounded(signal))
  }
  readCell(id: string, cell: string, offset = 0, signal?: AbortSignal, sheet?: string) {
    const params = new URLSearchParams({ cell, offset: String(offset) })
    if (sheet !== undefined) params.set('sheet', sheet)
    return this.get<CellPage>(this.asset(id) + '?' + params, bounded(signal))
  }
  preview(id: string, offset = 0, signal?: AbortSignal, sheet?: string) {
    const tab = sheet === undefined ? '' : '&sheet=' + encodeURIComponent(sheet)
    return this.get<Preview>(this.asset(id) + '?preview=1&offset=' + offset + tab, signal)
  }
  previewWatch(rootId: string, path: string, watch?: import('./watch.ts').Watch, signal?: AbortSignal) {
    return this.post<import('./watch.ts').WatchPreview>(
      '/api/watch-preview',
      { rootId, path, watch },
      bounded(signal),
    )
  }
  addRoot(path: string, signal?: AbortSignal) {
    return this.post<Root>('/api/roots', { path }, bounded(signal))
  }
  findFiles(roots: string[], q: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ q })
    for (const root of roots) query.append('rootId', root)
    return this.get<Directory>('/api/files/find?' + query, signal)
  }
  directory(rootId: string, folder = '', q = '', signal?: AbortSignal, cursor?: string) {
    return this.get<Directory>(
      '/api/files?' + new URLSearchParams({ rootId, folder, q, ...(cursor ? { cursor } : {}) }),
      signal,
    )
  }
  capture(rootId: string, path: string, signal?: AbortSignal) {
    return this.post<Resource>('/api/capture', { rootId, path }, bounded(signal))
  }
  references(task: string, signal?: AbortSignal) {
    return this.get<import('./references.ts').Reference[]>(
      '/api/references?' + new URLSearchParams({ task }),
      signal,
    )
  }
  snapshot(id: string, signal?: AbortSignal) {
    return this.get<import('./references.ts').Snapshot>(
      '/api/snapshot?' + new URLSearchParams({ id }),
      signal,
    )
  }
  diagnostics(task: string, turn: string, signal?: AbortSignal) {
    return this.get<import('./diagnostics.ts').Diagnostics>(
      '/api/diagnostics?' + new URLSearchParams({ task, turn }),
      signal,
    )
  }
  original(task: string, id: string, signal?: AbortSignal) {
    return this.get<{ turn: Turn; artifacts: Artifact[]; resources: Resource[] }>(
      '/api/turn?' + new URLSearchParams({ task, id }),
      signal,
    )
  }
  artifact(task: string, id: string, signal?: AbortSignal) {
    return this.get<Artifact>('/api/artifact?' + new URLSearchParams({ task, id }), signal)
  }
  library(task: string, category: 'files' | 'results', before?: number, signal?: AbortSignal) {
    return this.get<{ files: Resource[]; artifacts: Artifact[]; before?: number }>(
      '/api/library?' +
        new URLSearchParams({ task, category, ...(before ? { before: String(before) } : {}) }),
      signal,
    )
  }
  materials(taskId: string, signal?: AbortSignal) {
    return this.get<Resource[]>('/api/materials/' + encodeURIComponent(taskId), signal)
  }
  legacyGuide(agentId: string, signal?: AbortSignal) {
    return this.get<{ text: string }>('/api/legacy-guide?agent=' + encodeURIComponent(agentId), signal)
  }
  profiles(agentId: string, signal?: AbortSignal) {
    return this.get<import('./views.ts').ProfileChange[]>(
      '/api/profiles?agent=' + encodeURIComponent(agentId),
      signal,
    )
  }
  preferences(agentId: string, signal?: AbortSignal) {
    return this.get<import('./views.ts').MemoryChange[]>(
      '/api/preferences?agent=' + encodeURIComponent(agentId),
      signal,
    )
  }
  versions(id: string, revision?: number, signal?: AbortSignal) {
    return this.get<Method[]>(
      '/api/methods/' +
        encodeURIComponent(id) +
        '/versions' +
        (revision === undefined ? '' : '?revision=' + revision),
      signal,
    )
  }
  programSource(id: string, version: string, path: string, signal?: AbortSignal) {
    return this.get<{ text: string }>(
      '/api/skills/program?' + new URLSearchParams({ id, version, path }),
      signal,
    )
  }
  extensions(signal?: AbortSignal) {
    return this.get<ExtensionView>('/api/extensions', signal)
  }
  manageExtensions(action: ExtensionAction, signal?: AbortSignal) {
    return this.post<ExtensionView>('/api/extensions', action, signal)
  }
  models(signal?: AbortSignal) {
    return this.get<ModelSettings>('/api/models', signal)
  }
  changeModels(change: Configure) {
    return this.post<ModelSettings>('/api/models', change)
  }
  probe(data: Probe) {
    return this.post<string[]>('/api/models/discover', data)
  }
  checkConnect(signal?: AbortSignal) {
    return this.post<import('./connect.ts').RouteCheck>('/api/connect/check', {}, signal)
  }
  connections(signal?: AbortSignal) {
    return this.get<ConnectView>('/api/connect', signal)
  }
  lan(address: string | null) {
    return this.post<ConnectView>('/api/connect/lan', { address })
  }
  manage(action: Admin) {
    return this.post<ConnectView | Invitation>('/api/connect', action)
  }
  pair(data: Claim) {
    return this.post<Device>('/api/pair', data)
  }
  pairStatus(wait?: 'pending' | 'paused', signal?: AbortSignal) {
    return this.get<PairStatus>('/api/pair' + (wait ? '?wait=' + wait : ''), signal)
  }
}
