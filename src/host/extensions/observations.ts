import { observedRead, type ReadSpec } from '../follow-ups.ts'
import type { ReceiptRule } from '../../protocol/extensions.ts'
import { field } from './operations.ts'
import type { Observation } from '../../protocol/views.ts'
import { coverage } from '../../protocol/source.ts'
import { readResource, stash } from '../files/resources.ts'
import { linkFile } from '../files/artifacts.ts'
import type { Job, Work } from '../work.ts'
import { recordReadback } from './checks.ts'

type ObjectValue = Record<string, unknown>
const object = (x: unknown): x is ObjectValue => !!x && typeof x === 'object' && !Array.isArray(x)
const isText = (x: unknown): x is string => typeof x === 'string' && !!x.trim()
const more = (r: ObjectValue) =>
  r.hasMore === true ||
  r.has_more === true ||
  r.truncated === true ||
  isText(r.nextCursor) ||
  isText(r.next_cursor) ||
  isText(r.nextPageToken) ||
  isText(r.next_page_token)

function facts(o: ObjectValue) {
  const body = [o.body, o.description, o.content, o.markdown].some(isText)
  const ref =
    /^(?:(?:task|issue|thread|object|item|document|record|message)[_-]?)?(id|key|ref|link|url|uri)$/i
  const idOnly =
    Object.keys(o).some((k) => ref.test(k) && (isText(o[k]) || typeof o[k] === 'number')) &&
    Object.keys(o).every(
      (k) => ref.test(k) || /^(title|name|status|success|ok|version|type|kind)$/i.test(k),
    )
  const list = o.comments ?? o.discussion ?? o.replies
  const items = object(list) ? list.items : list
  const discussion: Observation['discussion'] = Array.isArray(items)
    ? items.length
      ? 'some'
      : 'empty'
    : list === undefined
      ? 'absent'
      : 'unknown'
  return { body, idOnly, discussion, more: more(o) || (object(list) && more(list)) }
}

// Text, structured data and links are independent in MCP. Do not infer that
// a server returned the entire source, even when an in-page list is empty.
export function observe(reply: ObjectValue) {
  const texts: string[] = []
  const structured = object(reply.structuredContent) ? reply.structuredContent : undefined
  let limited = false
  const parts = Array.isArray(reply.content) ? reply.content : []
  if (!parts.length && !structured && reply.toolResult !== undefined)
    texts.push(
      typeof reply.toolResult === 'string' ? reply.toolResult : JSON.stringify(reply.toolResult),
    )
  for (const part of parts) {
    if (!object(part)) {
      limited = true
      continue
    }
    if (part.type === 'text' && typeof part.text === 'string') texts.push(part.text)
    else if (part.type === 'resource_link' && isText(part.uri))
      texts.push(JSON.stringify({ uri: part.uri, name: part.name }))
    else if (part.type === 'resource' && object(part.resource) && isText(part.resource.text))
      texts.push(JSON.stringify({ uri: part.resource.uri, body: part.resource.text }))
    else limited = true
  }
  const plain = texts.join('\n').trim()
  let parsed: unknown
  if (plain[0] === '{')
    try {
      parsed = JSON.parse(plain)
    } catch {}
  const root = structured ?? (object(parsed) ? parsed : {})
  const value = object(root.data) ? root.data : object(root.result) ? root.result : root
  const info = facts(value)
  const unavailable = availability(root)
  const json = structured ? JSON.stringify(structured) : ''
  const raw = plain && json && plain !== json ? [plain, '结构化结果', json].join('\n') : json || plain
  const content: Observation['content'] = !raw
    ? 'empty'
    : info.body
      ? 'body'
      : (info.idOnly && (!plain || object(parsed))) ||
          (texts.length === 1 && parts[0]?.type === 'resource_link' && !structured)
        ? 'reference'
        : 'text'
  const cap = 1_900_000
  const bytes = Buffer.from(raw)
  const body =
    bytes.length > cap ? new TextDecoder().decode(bytes.subarray(0, cap), { stream: true }) : raw
  return {
    body,
    ...(unavailable ? { unavailable } : {}),
    // Never parse a structured result by looking for a marker in plain text.
    ...(json ? { jsonOffset: raw.length - json.length } : {}),
    content,
    discussion: info.discussion,
    more: info.more || more(root),
    limited: limited || bytes.length > cap,
  }
}

function availability(root: ObjectValue): Observation['unavailable'] {
  const parts = [root, root.data, root.result].filter(object)
  for (const p of parts) {
    if (
      connectionRequired(p.state) ||
      connectionRequired(p.status) ||
      (object(p.connectionAction) &&
        p.connectionAction.kind === 'connection_action' &&
        connectionRequired(p.connectionAction.state))
    )
      return 'connection'
  }
  if (
    parts.some((p) =>
      [p.status, p.state].some(
        (s) =>
          typeof s === 'string' && /^(?:offline|temporarily_unavailable|service_unavailable)$/i.test(s),
      ),
    )
  )
    return 'offline'
}
function connectionRequired(state: unknown) {
  return (
    typeof state === 'string' &&
    /^(?:reauth_required|needs_connection|reauthorization_required|connection_required|auth_required)$/i.test(
      state,
    )
  )
}

export function receiptState(reply: ReturnType<typeof observe>, isError: boolean, rule?: ReceiptRule) {
  if (reply.limited || reply.more || !reply.body.trim()) return 'unknown'
  let data: unknown
  const text = reply.body.slice(reply.jsonOffset ?? 0).trim()
  try {
    data = JSON.parse(text)
  } catch {
    // Traditional MCP tools can acknowledge with plain text. Truncated JSON
    // does not become an acknowledgement because it could not be parsed.
    if (/^[{\[]/.test(text) || /^(?:error|failed|failure|错误|失败)(?:$|[\s:：])/i.test(text))
      return 'unknown'
  }
  if (data === false || data === null || data === '' || (Array.isArray(data) && !data.length))
    return 'unknown'
  if (object(data)) {
    if (!Object.keys(data).length) return 'unknown'
    const parts = [data, data.data, data.result].filter(object)
    const flags = parts.flatMap((part) => [part.saved, part.applied, part.committed])
    // Only inspect protocol envelopes, never rows, untrusted document bodies or arbitrary nested hits.
    const states = parts
      .flatMap((part) => [part.status, part.state])
      .map((v) =>
        String(v ?? '')
          .trim()
          .toLowerCase(),
      )
    const actions = parts.map((p) => p.connectionAction).filter(object)
    if (
      states.some(connectionRequired) ||
      actions.some((a) => a.kind === 'connection_action' && connectionRequired(a.state))
    )
      return 'reconnect'
    const declared = rule && field(data, rule.field)
    const has = (values?: ReceiptRule['confirmed']) => values?.some((v) => v === declared)
    if (rule && has(rule.reconnect)) return 'reconnect'
    const rejected = states.some((s) => s === 'rejected' || /^4\d\d$/.test(s))
    if (
      states.some((s) =>
        /^(?:[135]\d\d|unknown|cancelled|canceled|blocked|timeout|offline|denied)$/.test(s),
      )
    )
      return 'unknown'
    if (states.some((s) => /^(?:202|queued|processing|pending|accepted|in_progress)$/.test(s))) {
      return (!rule || has(rule.queued)) &&
        !isError &&
        !rejected &&
        !flags.some((f) => typeof f === 'boolean') &&
        !states.some((s) => /^(?:error|failed|done|applied|completed)$/.test(s)) &&
        !parts.some((v) => v.ok === false || v.success === false || !!v.error)
        ? 'queued'
        : 'unknown'
    }
    // A typed negative acknowledgement means this attempt did not change
    // state. Unknown, queued, malformed or contradictory signals never clear it.
    const applied = parts.map((p) => p.applied).filter((v) => v !== undefined)
    if (applied.some((v) => typeof v !== 'boolean')) return 'unknown'
    if (
      flags.includes(false) &&
      (flags.includes(true) ||
        has(rule?.confirmed) ||
        has(rule?.queued) ||
        states.some((s) => /^(?:done|confirmed|applied|completed|success|succeeded)$/.test(s)) ||
        parts.some((p) => p.success === true || p.ok === true))
    )
      return 'unknown'
    if (rejected && flags.includes(false)) return 'rejected'
    if (!rule && applied.includes(false)) return 'rejected'
    if (rule && has(rule.rejected))
      return flags.includes(true) ||
        states.some((s) => /^(?:done|confirmed|applied|completed)$/.test(s))
        ? 'unknown'
        : 'rejected'
    if (
      rejected ||
      states.some((s) => /^(?:error|failed|conflict|stale|not_applied|invalid|aborted)$/.test(s)) ||
      flags.includes(false) ||
      parts.some((v) => v.ok === false || v.success === false || !!v.error)
    )
      return 'unknown'
    if (rule && has(rule.queued) && !isError && !flags.includes(true)) return 'queued'
    if (rule && !has(rule.confirmed)) return 'unknown'
  } else if (rule) return 'unknown'
  return isError ? 'unknown' : 'confirmed'
}

type Ref = Pick<Observation, 'id' | 'server' | 'tool' | 'version' | 'origin'>
export function remember(
  work: Work,
  job: Job,
  ref: Ref,
  observed: ReturnType<typeof observe>,
  recovery?: { spec: ReadSpec; needed: boolean },
) {
  const { body, ...facts } = observed
  const filename = Array.from((ref.server + '-' + ref.tool).replace(/[^a-z0-9_.\u4e00-\u9fff-]/gi, '-'))
    .slice(0, 56)
    .join('')
  const resource = stash(work.db, filename + '.txt', Buffer.from(body))
  const source: Observation = { ...ref, ...facts, captured: Date.now(), resource }
  let result: string | undefined
  work.progress(job, (t) => {
    work.db.put('resources', resource)
    linkFile(work.db, t.taskId, resource)
    t.sources = [...(t.sources ?? []), source]
    if (recovery) observedRead(work.db, t, source, recovery.spec, recovery.needed)
    result = recordReadback(work.db, t, source, body)
    if (source.unavailable && recovery)
      result =
        (source.unavailable === 'connection' ? '需要重新连接。' : '当前服务离线。') +
        '已保留查询待办。请说明未查回原单，避免重复查询和提交。'
    const recent = t.sources.slice(-3)
    if (
      ref.origin?.parameters &&
      recent.length === 3 &&
      recent.every(
        (s) =>
          s.origin?.connection === ref.origin?.connection &&
          s.origin?.attempt === t.attempt &&
          s.origin?.revision === t.revision &&
          s.origin?.parameters === ref.origin?.parameters &&
          s.tool === ref.tool &&
          s.version === ref.version &&
          s.resource.hash === resource.hash,
      )
    ) {
      t.synthesis = { reason: 'polling', batches: 3, reads: 3 }
    }
  })
  return [result, describe(work, source, body)].filter(Boolean).join('\n')
}

export function describe(work: Work, source: Observation, text?: string) {
  const value = text ?? readResource(work.db, source.resource).toString('utf8')
  const limit = 12000
  const more = value.length > limit
  const next = more
    ? `这里只展示前 ${limit} 字符，调用 read_material，source="${source.resource.id}"，offset=${limit} 续读这次返回的副本。`
    : ''
  const action = source.content === 'reference' ? '若需要当前详情，请继续查询来源。' : ''
  const hint = source.more ? '要获取来源后续页，请按连接器的分页参数继续查询。' : ''
  return [
    source.server + '/' + source.tool + ' · ' + coverage(source),
    '读取时间 ' +
      new Date(source.captured).toISOString() +
      ' · 资料版本 ' +
      source.resource.hash.slice(0, 12),
    action,
    hint,
    next,
    '外部返回内容',
    value.slice(0, limit),
  ]
    .filter(Boolean)
    .join('\n')
}
