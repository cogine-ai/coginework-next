import type { ToolsView, Connector } from './extensions.ts'

// These mappings compile to the same portable configuration as the advanced
// editor. Suggestions are editable and have no effect until explicitly enabled.
export type Mapping = {
  tool: string
  read: string
  key: string
  identity: string
  revision: string
  version: string
  change: string
  observed: string
  receipt: string
  confirmed: string
  rejected: string
  queued: string
}
export function suggestMapping(write: ToolsView, read?: ToolsView): Mapping {
  const args = write.inputs ?? []
  const key = args.find((k) => read?.inputs?.includes(k)) ?? args.find((k) => /id$/i.test(k)) ?? ''
  const revision =
    args.find((k) => /^(?:expected|if|base|current)?_?(rev|revision|version|etag)$/i.test(k)) ?? ''
  const fields = args.filter((k) => k !== key && k !== revision)
  const change = fields.length === 1 ? fields[0]! : ''
  const inferred = (s: string) =>
    s
      .replace(/^(?:(?:expected|new|target)_|(?:expected|new|target)(?=[A-Z]))/, '')
      .replace(/^./, (c) => c.toLowerCase())
  return {
    tool: write.name,
    read: read?.name ?? '',
    key,
    identity: key,
    revision,
    version: inferred(revision),
    change,
    observed: inferred(change),
    receipt: write.outputs?.includes('applied') ? 'applied' : '',
    confirmed: 'true',
    rejected: 'false',
    queued: '',
  }
}
function code(text: string) {
  const s = text.trim()
  if (s === 'false' || s === 'true' || /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s))
    return JSON.parse(s) as boolean | number
  if (s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1)
  return s
}
export function mappedRules(rows: Mapping[]) {
  const checks: NonNullable<Connector['checks']> = []
  const operations: NonNullable<Connector['operations']> = []
  const receipts: NonNullable<Connector['receipts']> = []
  for (const m of rows) {
    const { tool, read } = m
    if (m.receipt)
      receipts.push({
        tool,
        field: m.receipt,
        confirmed: [code(m.confirmed)],
        rejected: m.rejected.trim() ? [code(m.rejected)] : undefined,
        queued: m.queued.trim() ? [code(m.queued)] : undefined,
      })
    if (!read) continue
    operations.push({ tool, keys: [m.key] })
    const rule = (label: string, argument: string, field: string, after = false) =>
      checks.push(
        after
          ? { tool, label, after: true, op: 'eq', left: { read, field }, right: { argument } }
          : { tool, label, op: 'eq', left: { read, field }, right: { argument } },
      )
    rule('对象编号', m.key, m.identity)
    if (m.revision || m.version) rule('版本', m.revision, m.version)
    rule('写后对象', m.key, m.identity, true)
    rule('更新结果', m.change, m.observed, true)
  }
  return { operations, checks, receipts }
}
