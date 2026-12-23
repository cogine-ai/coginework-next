import type { Artifact, Turn } from '../../protocol/views.ts'
import { compute, numberReader } from './arithmetic.ts'

// These observations are not a schema guessed from natural language. Only
// declared bindings can fail a numeric check. A row and a summary may share
// the same key without expressing the same value.
export function jsonStructure(
  body: string,
  positions: (string | undefined)[] = [],
): {
  root: string
  fields?: [string, string][]
  boundBelowRoot?: string[]
  clipped?: boolean
} {
  const value: unknown = JSON.parse(body)
  const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { root: kind(value) }
  const below = new Set<string>()
  for (const path of positions) {
    if (!path?.startsWith('/') || path.lastIndexOf('/') === 0 || path.includes('{value}')) continue
    const key = path
      .slice(path.lastIndexOf('/') + 1)
      .replaceAll('~1', '/')
      .replaceAll('~0', '~')
    if (!Object.hasOwn(value, key) && key.length <= 64) below.add(key)
  }
  const keys = Object.keys(value)
  const fields = keys
    .slice(0, 24)
    .map((k): [string, string] => [k.slice(0, 64), kind((value as Record<string, unknown>)[k])])
  return {
    root: 'object',
    fields,
    ...(below.size ? { boundBelowRoot: [...below].slice(0, 24) } : {}),
    clipped: below.size > 24 || keys.length > fields.length || keys.some((k) => k.length > 64),
  }
}

export function jsonReceipt(
  body: string,
  turn: Pick<Turn, 'calculations'>,
  file: Pick<Artifact, 'name' | 'id'>,
) {
  const bound = (turn.calculations ?? []).filter(
    (c) => c.at && (c.file === file.name || c.file === file.id),
  )
  const shape = jsonStructure(
    body,
    bound.map((c) => c.at),
  )
  const read = numberReader(body)
  const checks = bound.slice(0, 24).map((c) => {
    const expected = compute(c.expression)
    try {
      const actual = read(c.at!)
      return actual === expected ? [c.at, actual, '一致'] : [c.at, actual, '应为 ' + expected]
    } catch {
      return [c.at, '未读到可比较的数值']
    }
  })
  const lines = ['已回读本版，根类型和顶层键、类型（仅作数据）' + JSON.stringify(shape)]
  if (shape.boundBelowRoot)
    lines.push(
      'boundBelowRoot 列出的键在嵌套位置登记了核对，根对象没有这些键。若要求整体数值，请补齐并核对汇总字段。',
    )
  if (checks.length) {
    lines.push('登记位置、实值、与算式对照（仅作数据）' + JSON.stringify(checks))
    if (bound.length > checks.length) lines.push('这里只展示前 ' + checks.length + ' 项。')
  }
  lines.push(
    '请逐项核对用户要求的范围、键名和类型。明细字段与整体字段分开检查。位置或取值有误时请修正。',
  )
  return lines.join('\n')
}

// A whole-order request for named numeric fields with individually locatable
// checks has to identify ONE set of fields. Two independently correct rows
// don't identify which one is the aggregate. Do not impose a schema on an
// ordinary JSON file, an array of records, examples or user-specified groups.
export function aggregateGap(request: string, name: string, body: string, pointers: string[]) {
  const at = request.indexOf(name)
  if (
    at < 0 ||
    request.length > 6000 ||
    !/(?:整体|整[批单份]|这批|本批|全部合计|汇总|总计|合计|顶层|根对象|\b(?:overall|aggregate|grand total|top[ -]level)\b)/iu.test(
      request,
    ) ||
    !/(?:都|均|全部)(?:应|必须|要求)?(?:为|是)(?:数值|数字)|\ball (?:numeric|numbers)\b/iu.test(
      request,
    ) ||
    !/(?:定位|字段级|逐项复算|绑定|指针|\b(?:pointer|per[ -]field)\b)/iu.test(request) ||
    /(?:示例|举例|例如|模板|数组|嵌套|分组|按组|分项|每(?:一)?(?:条|行|组|类|个(?!字段|键|数值)|件|种)|逐(?:条|行|组)|\b(?:array|nested|example|per (?:row|item|group)|each (?:row|item|group))\b)/iu.test(
      request,
    )
  )
    return
  const definitions = request.slice(at + name.length)
  const keys = new Set(
    Array.from(
      definitions.matchAll(
        /(?:^|[，,。;；：:\s])[\x60"“]?([A-Za-z_][\w-]{0,62})[\x60"”]?\s*(?:(?:表示|代表|是|为)(?!否)|\b(?:means|is)\b)/giu,
      ),
      (m) => m[1]!,
    ),
  )
  if (keys.size < 2 || keys.size > 24) return
  const groups = new Map<string, Set<string>>()
  for (const path of pointers) {
    if (!path.startsWith('/') || path.includes('{value}')) continue
    const sep = path.lastIndexOf('/')
    const key = path.slice(sep + 1)
    if (!keys.has(key)) continue
    const parent = path.slice(0, sep)
    const found = groups.get(parent) ?? new Set<string>()
    found.add(key)
    groups.set(parent, found)
  }
  const labels = [...keys].join('、')
  const whole = [...groups].filter(([, fields]) => fields.size === keys.size)
  const root = groups.get('')
  // A single explicitly bound nested summary is fine. Prefer a complete
  // top-level set if the author also elected to include supporting rows.
  const parent =
    root?.size === keys.size
      ? ''
      : whole.length === 1 && !/(?:顶层|根对象|\btop[ -]level\b)/iu.test(request)
        ? whole[0]![0]
        : undefined
  if (parent === undefined)
    return (
      '在「' +
      name +
      '」中未找到唯一一组已登记的整体数值 ' +
      labels +
      '。请核对范围，补齐汇总与对应 calculate 路径，保留已有明细。'
    )
  let target: unknown
  try {
    target = JSON.parse(body)
  } catch {
    return '无法解析「' + name + '」，请先核对本版 JSON。'
  }
  if (parent)
    for (const step of parent.slice(1).split('/')) {
      const part = step.replaceAll('~1', '/').replaceAll('~0', '~')
      if (!target || typeof target !== 'object' || !Object.hasOwn(target, part))
        return '请核对「' + name + '」的汇总位置 ' + parent + '。'
      target = (target as Record<string, unknown>)[part]
    }
  for (const key of keys) {
    if (
      !target ||
      typeof target !== 'object' ||
      !Object.hasOwn(target, key) ||
      typeof (target as Record<string, unknown>)[key] !== 'number'
    )
      return '请在「' + name + '」的 ' + parent + '/' + key + ' 写入用户要求的 JSON 数字。'
  }
}
