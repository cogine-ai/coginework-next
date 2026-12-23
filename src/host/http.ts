import { englishDiagnostic } from './user-messages.ts'
import { servePageFrame } from './page-frame.ts'
import { ZodError } from 'zod'
import { type IncomingMessage, type ServerResponse } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { pipeline } from 'node:stream'
import { createGunzip } from 'node:zlib'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check, WorkError } from './errors.ts'

function errorText(source: string) {
  const message = englishDiagnostic(source)
  return message ? { en: { message } } : undefined
}

export function errorInfo(error: unknown) {
  if (error instanceof WorkError)
    return {
      code: error.code,
      message: error.message,
      translations: errorText(error.message),
      status: error.status,
    }
  if (error instanceof ZodError) {
    const issue = error.issues[0]
    return {
      code: 'invalid_request',
      translations: {
        en: {
          message: issue?.path.length
            ? 'Check the input field ' + issue.path.join('.') + '.'
            : 'Check your input.',
        },
      },
      message: `请检查输入字段 ${issue?.path.join('.') || ''}`.trim(),
      status: 400,
    }
  }
  const message = '操作没有完成，请检查主机日志'
  return { code: 'internal', message, translations: errorText(message), status: 500 }
}

export const projectRoot = fileURLToPath(new URL('../../', import.meta.url))
export const webRoot = resolve(projectRoot, 'dist/web')
const staticTypes: Record<string, string> = {
  '.txt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
}

/** RFC 9110 section 12.5.3. Never compress private data or do per-request compression. */
export function representation(accept: string | undefined, gzip: boolean) {
  const preferences = new Map<string, number>()
  for (const entry of accept?.toLowerCase().split(',') ?? []) {
    const m = /^\s*(gzip|identity|\*)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(
      entry,
    )
    if (m) preferences.set(m[1]!, Number(m[2] ?? 1))
  }
  const any = preferences.get('*')
  const quality = gzip ? (preferences.get('gzip') ?? any ?? 0) : 0
  const identity = preferences.get('identity')
  if (quality > 0 && quality >= (identity ?? 0)) return 'gzip'
  if (identity === 0 || (identity === undefined && any === 0))
    throw new WorkError('encoding', '没有可用的编码方式', 406)
  return 'identity'
}

export function serveWeb(req: IncomingMessage, res: ServerResponse, path: string) {
  check(req.method === 'GET' || req.method === 'HEAD', 'missing', '资源不存在', 404)
  if (path === '/interactive-frame.html') return servePageFrame(res, req.method === 'HEAD')
  let file = resolve(webRoot, '.' + path)
  check(file.startsWith(webRoot + sep) || file === webRoot, 'bad_path', '无效的资源路径', 400)
  const asset = path.startsWith('/assets/')
  if (!extname(file) && !asset) file = resolve(webRoot, 'index.html')
  check(!file.endsWith('.gz'), 'file_missing', '资源不存在', 404)
  const compressed = asset && statSync(file + '.gz', { throwIfNoEntry: false })?.isFile()
  const format = representation(req.headers['accept-encoding'], !!compressed)
  const source = compressed ? file + '.gz' : file
  const stat = statSync(source, { throwIfNoEntry: false })
  check(stat && stat.isFile(), 'file_missing', '没有找到工作台，请先构建 Web 版本', 404)
  // Only this entry point and dedicated worker scripts need the layout engines.
  if (path === '/office.html' || (path.startsWith('/assets/') && /[Ww]orker.*\.m?js$/.test(path))) {
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; base-uri 'none'; frame-ancestors 'self'; object-src 'none'; frame-src 'none'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' blob: data:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob:; worker-src 'self' blob:",
    )
  }
  res.setHeader('content-type', staticTypes[extname(file)] ?? 'application/octet-stream')
  res.setHeader('cache-control', asset ? 'public,max-age=31536000,immutable' : 'no-cache')
  if (compressed) res.setHeader('vary', 'Accept-Encoding')
  if (format === 'gzip') res.setHeader('content-encoding', 'gzip')
  const expand = compressed && format === 'identity'
  if (!expand) res.setHeader('content-length', stat.size)
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const finish = (err: NodeJS.ErrnoException | null) => {
    if (err) res.destroy()
  }
  if (expand) pipeline(createReadStream(source), createGunzip(), res, finish)
  else pipeline(createReadStream(source), res, finish)
}
export function headers(res: ServerResponse) {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('referrer-policy', 'no-referrer')
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; form-action 'self'; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:",
  )
}
export function json(res: ServerResponse, body: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
export async function bytes(req: IncomingMessage, max: number) {
  check(Number(req.headers['content-length'] ?? 0) <= max, 'too_large', '内容过大', 413)
  const data: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    check(total <= max, 'too_large', '内容过大', 413)
    data.push(chunk)
  }
  return Buffer.concat(data)
}
export async function input(req: IncomingMessage): Promise<unknown> {
  const raw = await bytes(req, 2500000)
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw new WorkError('invalid_json', '请求格式无效', 400)
  }
}
