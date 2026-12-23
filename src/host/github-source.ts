import type { ExternalItem, Snapshot } from '../protocol/references.ts'
import { parseIssue, coverageText } from '../protocol/references.ts'
import { check, WorkError } from './errors.ts'

// Reads public issue threads only. Never inherit Git or CLI credentials, follow
// a redirect or take pagination URLs, API hosts or headers from a document.
export type PublicReader = (input: string, init: RequestInit) => Promise<Response>
type Row = Record<string, unknown>
const object = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value)
const line = (s: unknown) =>
  typeof s === 'string'
    ? s
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 360)
    : ''
async function read(reader: PublicReader, path: string, signal: AbortSignal) {
  const response = await reader('https://api.github.com/repos/' + path, {
    signal,
    redirect: 'error',
    credentials: 'omit',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CogineWork-Next' },
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    if ([403, 429].includes(response.status))
      throw new WorkError('source_limit', 'GitHub 暂时限制了读取，稍后再试。')
    throw new WorkError('source_offline', '无法读取公开事项。请核对链接，私有事项可使用已配置的 MCP。')
  }
  const bytes = response.body?.getReader()
  check(bytes, 'source_empty', '来源没有返回可读内容')
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await bytes.read()
    if (done) break
    size += value.byteLength
    if (size > 5000000) {
      await bytes.cancel().catch(() => {})
      throw new WorkError('too_large', '来源返回的单页内容过长')
    }
    chunks.push(value)
  }
  return {
    value: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown,
    next: /rel="next"/.test(response.headers.get('link') ?? ''),
  }
}
export type CapturedItem = Omit<Snapshot, 'resource' | 'id'> & { text: string }
export async function readPublicItem(
  reader: PublicReader,
  item: ExternalItem,
  signal: AbortSignal,
): Promise<CapturedItem> {
  const path = item.repository + '/issues/' + item.number
  let raw: unknown
  try {
    raw = (await read(reader, path, signal)).value
  } catch (error) {
    if (error instanceof WorkError) throw error
    throw new WorkError('source_offline', '暂时无法连接 GitHub，已保留上次核对的副本。', 502)
  }
  check(
    object(raw) &&
      typeof raw.html_url === 'string' &&
      parseIssue(raw.html_url)?.url === item.url &&
      raw.number === item.number &&
      (item.kind === 'pull') === object(raw.pull_request) &&
      typeof raw.id === 'number' &&
      Number.isSafeInteger(raw.id),
    'source_mismatch',
    '来源返回的仓库、事项编号或类型与原链接不符。请核对原页面。',
  )
  const title = line(raw.title)
  check(title, 'source_empty', '来源没有返回标题')
  const state: Snapshot['state'] =
    object(raw.pull_request) && raw.pull_request.merged_at
      ? 'merged'
      : raw.state === 'open' || raw.state === 'closed'
        ? raw.state
        : 'unknown'
  const details = typeof raw.body === 'string' ? raw.body.trim() : ''
  const body: Snapshot['body'] = details
    ? 'available'
    : raw.body === null || typeof raw.body === 'string'
      ? 'empty'
      : 'unavailable'
  const expected =
    typeof raw.comments === 'number' && Number.isSafeInteger(raw.comments) && raw.comments >= 0
      ? raw.comments
      : undefined
  const parts: string[] = [],
    seen = new Set<number>()
  let used = 0
  let discussion: Snapshot['discussion'] = 'unavailable'
  // Keep a consistent, bounded prefix. A page error cannot make remaining
  // comments count as absent. Inline reviews are a separate API.
  try {
    pages: for (let page = 1; page <= 3; page++) {
      const { value, next } = await read(reader, path + '/comments?per_page=100&page=' + page, signal)
      if (!Array.isArray(value)) break
      for (const comment of value) {
        if (
          !object(comment) ||
          typeof comment.id !== 'number' ||
          !Number.isSafeInteger(comment.id) ||
          seen.has(comment.id) ||
          typeof comment.body !== 'string' ||
          String(comment.issue_url).toLowerCase() !== 'https://api.github.com/repos/' + path
        )
          break pages
        const text = comment.body.trim(),
          name = object(comment.user) ? line(comment.user.login) : ''
        used += Buffer.byteLength(text)
        if (used > 1200000) break pages
        seen.add(comment.id)
        parts.push('### ' + (name || '用户') + ' · ' + line(comment.created_at) + '\n\n' + text)
      }
      if (!next) {
        discussion =
          expected !== undefined && expected !== parts.length
            ? 'incomplete'
            : parts.length
              ? 'read'
              : 'empty'
        break
      }
    }
  } catch {
    /* Retain the separately verified body. */
  }
  if (parts.length && discussion === 'unavailable') discussion = 'incomplete'
  const checked = Date.now(),
    comments = parts.length
  const updated =
    typeof raw.updated_at === 'string' && Number.isFinite(Date.parse(raw.updated_at))
      ? new Date(raw.updated_at).toISOString()
      : undefined
  const meta = {
    item,
    externalId: String(raw.id),
    title,
    state,
    checked,
    updated,
    body,
    discussion,
    expected,
    comments,
  }
  const text = [
    '# ' + title,
    '[打开原事项](' + item.url + ') · ' + state,
    '核对时间 ' + new Date(checked).toISOString(),
    updated ? '来源更新时间 ' + updated : '',
    coverageText(meta),
    '## 正文',
    details || '（无可用正文）',
    ...(parts.length ? ['## 讨论', ...parts] : []),
  ]
    .filter(Boolean)
    .join('\n\n')
  return { ...meta, text }
}
