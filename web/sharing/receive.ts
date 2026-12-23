import { parseMultipartRequest } from '@mjackson/multipart-parser'
import { type Shared, acceptShare, inboxLanguage } from './inbox.ts'
import { languageFor, languagePreference } from '../../src/protocol/language.ts'

// Only navigations are handled. API, workspace contents, models and sessions
// always go to the network. No offline copy of the workspace is kept.
type Worker = {
  addEventListener(
    name: 'fetch',
    fn: (event: { request: Request; respondWith: (r: Promise<Response>) => void }) => void,
  ): void
  addEventListener(
    name: 'activate',
    fn: (event: { waitUntil: (p: Promise<void>) => void }) => void,
  ): void
  clients: { claim: () => Promise<void> }
}
const worker = globalThis as unknown as Worker
async function offline(incoming: boolean) {
  const saved = await inboxLanguage().catch(() => undefined)
  const language = languageFor(languagePreference(saved), navigator.language)
  const zh = language === 'zh-CN'
  const title = zh ? '等待连接' : 'Waiting for connection'
  const heading = zh ? '暂时连接不到工作台' : 'Can’t reach the workspace'
  const detail = incoming
    ? zh
      ? '请联网后继续查看这份分享。尚未发送给助手。'
      : 'Reconnect to review what you shared. Nothing has been sent to the assistant.'
    : zh
      ? '请确认这台设备能连接工作主机，再重试。'
      : 'Check this device’s connection to the host and try again.'
  const retry = zh ? '重新连接' : 'Reconnect'
  return new Response(
    `<!doctype html><html lang="${language}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CogineWork · ${title}</title><style>body{margin:16vh auto;padding:0 8vw;max-width:430px;font:16px/1.6 system-ui;color:#20242c}h1{font-size:24px}p{color:#606878;margin-bottom:28px}a{background:#20242c;color:white;text-decoration:none;padding:11px 20px;border-radius:12px}</style><main><b>CogineWork</b><h1>${heading}</h1><p>${detail}</p><a href="">${retry}</a></main></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  )
}
// In WebKit request.formData() can turn a part with a non-ASCII filename
// into plain text. Parse the boundary as bytes so images and Office files survive.
async function multipart(req: Request) {
  const text = new Map<string, string>()
  const files: Shared['files'] = []
  let total = 0
  for await (const part of parseMultipartRequest(req, {
    maxFileSize: 30 * 1024 * 1024,
    maxHeaderSize: 8192,
  })) {
    total += part.size
    if (total > 32 * 1024 * 1024) return 'large'
    if (part.name === 'files') {
      if (!part.filename) return 'incomplete'
      if (files.length >= 12) return 'large'
      files.push({ name: part.filename, size: part.size, data: part.arrayBuffer })
    } else if (part.name && ['title', 'text', 'url'].includes(part.name) && !part.filename) {
      if (part.size > 256000) return 'large'
      text.set(part.name, part.text.trim())
    } else return 'incomplete'
  }
  const body = [...new Set(['title', 'text', 'url'].map((k) => text.get(k)).filter(Boolean))].join('\n')
  return acceptShare(body, files)
}
async function receive(req: Request) {
  let id = 'error'
  try {
    id =
      Number(req.headers.get('content-length') ?? 0) > 32 * 1024 * 1024 ? 'large' : await multipart(req)
  } catch {
    /* Storage denied, malformed request or quota. Never forward to the host. */
  }
  return Response.redirect(new URL('/receive/?incoming=' + id, location.origin), 303)
}
worker.addEventListener('activate', (e) => e.waitUntil(worker.clients.claim()))
worker.addEventListener('fetch', (e) => {
  const req = e.request,
    url = new URL(req.url)
  if (url.origin !== location.origin || req.mode !== 'navigate') return
  if (req.method === 'POST' && url.pathname === '/receive/') e.respondWith(receive(req))
  else if (req.method === 'GET' && url.pathname === '/receive/') {
    const id = url.searchParams.get('incoming')
    const dest = new URL('/', location.origin)
    if (id) dest.searchParams.set('incoming', id)
    e.respondWith(
      fetch('/app.webmanifest', {
        method: 'HEAD',
        cache: 'no-store',
        signal: AbortSignal.timeout(5500),
      }).then(
        (r) => (r.ok ? Response.redirect(dest, 303) : offline(!!id)),
        () => offline(!!id),
      ),
    )
  }
})
