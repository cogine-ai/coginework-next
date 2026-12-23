import BigNumber from 'bignumber.js'
import { check, WorkError } from '../errors.ts'

const Decimal = BigNumber.clone({
  DECIMAL_PLACES: 30,
  ROUNDING_MODE: BigNumber.ROUND_HALF_UP,
  RANGE: 150,
})
const literal = /^-?(?:\d+\.?\d*|\.\d+)$/
function bounded(n: BigNumber) {
  check(
    n.isFinite() && n.precision() <= 160 && Math.abs(n.e ?? 0) <= 90,
    'invalid_calculation',
    '数字超出范围或除数为零。',
  )
  return n
}
function number(n: BigNumber) {
  return bounded(n).decimalPlaces(18).toFixed()
}

// A closed decimal grammar. No variables, escaping, dynamic evaluation or I/O.
// Convert clock literals to minutes, so that division by 60 is always explicit.
export function compute(source: string) {
  check(source.length <= 320, 'long_calculation', '请拆成较短的算式。')
  const input = source
    .normalize('NFKC')
    .replaceAll('×', '*')
    .replace(/([\d)])(\s*)[xX](?=\s*[\d.(])/g, '$1$2*')
    .replaceAll('÷', '/')
    .replaceAll('−', '-')
    .replaceAll('≤', '<=')
    .replaceAll('≥', '>=')
    .trim()
  const parts: string[] = []
  const scan = /\s*(\d{1,2}:\d{2}|\d+(?:\.\d+)?|\.\d+|[a-z]+|<=|>=|==|!=|&&|\|\||[-+*/%(),<>=])/iy
  for (let i = 0; i < input.length;) {
    const part = scan.exec(input)
    check(
      part && parts.length < 140,
      'invalid_calculation',
      '仅支持十进制数、时间、四则运算、百分比、比较和常用函数。请移除单位和变量。',
    )
    parts.push(part[1]!.toLowerCase())
    i = scan.lastIndex
  }
  let pos = 0
  function take(s: string) {
    if (parts[pos] !== s) return false
    pos++
    return true
  }
  function factor(depth: number): BigNumber {
    check(depth <= 18, 'invalid_calculation', '嵌套层数太多。')
    const token = parts[pos++]
    check(token, 'invalid_calculation', '算式不完整。')
    let result: BigNumber
    if (token === '+' || token === '-') return factor(depth + 1).times(token === '-' ? -1 : 1)
    if (token === '(') {
      result = add(depth + 1)
      check(take(')'), 'invalid_calculation', '括号未配对。')
    } else if (literal.test(token)) {
      check(token.length <= 45, 'invalid_calculation', '数字过长。')
      result = new Decimal(token)
    } else if (token.includes(':')) {
      const [h, m] = token.split(':').map(Number) as [number, number]
      check(h < 24 && m < 60, 'invalid_calculation', '请核对时刻。')
      result = new Decimal(h * 60 + m)
    } else {
      check(take('('), 'invalid_calculation', '请提供明确的数字。')
      const first = add(depth + 1),
        args = [first]
      while (take(',')) args.push(add(depth + 1))
      check(take(')'), 'invalid_calculation', '函数括号未配对。')
      const second = args[1]
      if (token === 'sum') result = Decimal.sum(...args)
      else if (token === 'min') result = Decimal.min(...args)
      else if (token === 'max') result = Decimal.max(...args)
      else if (token === 'ceil' && args.length === 1) result = first.integerValue(Decimal.ROUND_CEIL)
      else if (token === 'floor' && args.length === 1) result = first.integerValue(Decimal.ROUND_FLOOR)
      else if (
        token === 'round' &&
        args.length <= 2 &&
        (!second || (second.isInteger() && second.gte(0) && second.lte(18)))
      )
        result = first.decimalPlaces(second?.toNumber() ?? 0)
      else if (token === 'hours' && args.length === 2 && second && second.gte(first))
        result = second.minus(first).div(60)
      else
        throw new WorkError('invalid_calculation', '请检查函数及参数。hours(开始,结束) 仅支持同一天。')
    }
    return bounded(take('%') ? result.div(100) : result)
  }
  function multiply(depth: number) {
    let n = factor(depth)
    while (parts[pos] === '*' || parts[pos] === '/') {
      const op = parts[pos++],
        v = factor(depth)
      n = bounded(op === '*' ? n.times(v) : n.div(v))
    }
    return n
  }
  function add(depth: number) {
    let n = multiply(depth)
    while (parts[pos] === '+' || parts[pos] === '-') {
      const op = parts[pos++],
        v = multiply(depth)
      n = bounded(op === '+' ? n.plus(v) : n.minus(v))
    }
    return n
  }
  // Compare decimals before combining predicates. Evaluate each operand,
  // even when an earlier predicate would determine the result, so a bad
  // denominator or a malformed clause cannot disappear through short-circuiting.
  function compare(a: BigNumber) {
    const op = parts[pos++]
    check(
      op && ['=', '==', '!=', '>=', '>', '<', '<='].includes(op),
      'invalid_calculation',
      '每个条件需分别比较两个数。多个比较用 and、or 连接。',
    )
    const b = add(0)
    switch (op) {
      case '=':
      case '==':
        return a.eq(b)
      case '!=':
        return !a.eq(b)
      case '>=':
        return a.gte(b)
      case '>':
        return a.gt(b)
      case '<':
        return a.lt(b)
      default:
        return a.lte(b)
    }
  }
  const first = add(0)
  if (pos === parts.length) return number(first)
  let group = compare(first)
  let matched = false
  while (pos < parts.length) {
    const join = parts[pos++]
    check(
      join === 'and' || join === 'or' || join === '&&' || join === '||',
      'invalid_calculation',
      '多个条件需要用 and、or 连接，例如 40>=10 and 40*3<=160。',
    )
    const next = compare(add(0))
    if (join === 'or' || join === '||') {
      matched ||= group
      group = next
    } else group &&= next
  }
  return String(matched || group)
}

// Validate the location while the model can still revise the call. An invalid
// location must never become a permanent requirement for a future file.
export function numberLocation(at: string) {
  if (at.startsWith('/') && !at.includes('{value}')) {
    check(!/~(?![01])/.test(at), 'missing_field', 'JSON 指针中的 ~ 要写作 ~0，字段名内的 / 写作 ~1。')
    return { kind: 'pointer' as const }
  }
  const [prefix = '', suffix, ...more] = at.split('{value}')
  check(
    suffix !== undefined &&
      !more.length &&
      (prefix + suffix).trim() &&
      !/[\d.]$/.test(prefix) &&
      !/^[\d]/.test(suffix),
    'missing_field',
    'at 应为 JSON 指针如 /total，或带原样占位符的唯一文字如“合计 {value} 元”。比较候选时只传 label 和 expression，不传 file 和 at。',
  )
  return { kind: 'template' as const, prefix, suffix }
}

// Match a declared JSON pointer or one literal template. A coincidental match
// elsewhere (even in the next row) cannot verify a field.
export function readNumber(body: string, at: string) {
  return numberReader(body)(at)
}

// One exact parse per edition, even if the agent bound many calculations.
export function numberReader(body: string) {
  let parsed: unknown
  return (at: string) => {
    let raw: unknown
    const location = numberLocation(at)
    if (location.kind === 'pointer') {
      // Native JSON numbers can round a long mantissa before a comparison.
      // Retain the source spelling while parsing on the host.
      try {
        if (parsed === undefined)
          parsed = JSON.parse(body, (_key: string, value: unknown, context?: { source?: string }) =>
            typeof value === 'number' ? (context?.source ?? value) : value,
          )
      } catch {
        throw Error('定位字段需要 JSON 文件。')
      }
      let item = parsed
      for (const key of at.slice(1).split('/')) {
        const name = key.replaceAll('~1', '/').replaceAll('~0', '~')
        check(
          item &&
            typeof item === 'object' &&
            Object.hasOwn(item, name) &&
            (!Array.isArray(item) || /^(0|[1-9]\d*)$/.test(name)),
          'missing_field',
          '请核对 JSON 字段路径。',
        )
        item = (item as Record<string, unknown>)[name]
      }
      raw = item
    } else {
      const { prefix, suffix } = location
      const anchor = prefix || suffix
      const start = body.indexOf(anchor)
      check(
        start >= 0 && start === body.lastIndexOf(anchor),
        'missing_field',
        '请提供文件中唯一出现的标签。',
      )
      if (!prefix) {
        const left = body.slice(Math.max(0, start - 180), start)
        const match = left.match(/-?(?:\d+\.?\d*|\.\d+)$/)
        check(
          match && match[0].length < 180 && !/[\d.,，eE+-]$/u.test(left.slice(0, match.index)),
          'missing_field',
          '请核对唯一标签前的数值。',
        )
        raw = match[0]
      } else {
        const rest = body.slice(start + prefix.length)
        const match = rest.match(/^-?(?:\d+\.?\d*|\.\d+)/)
        check(
          match &&
            rest.slice(match[0].length).startsWith(suffix) &&
            !/^(?:[,，]\d{3}|[eE][-+]?\d|\.\d)/.test(rest.slice(match[0].length)),
          'missing_field',
          '原文中没有找到该数值。',
        )
        raw = match[0]
      }
    }
    check(
      (typeof raw === 'string' ||
        (typeof raw === 'number' && Math.abs(raw) <= Number.MAX_SAFE_INTEGER)) &&
        literal.test(String(raw)) &&
        String(raw).length <= 45,
      'missing_field',
      '未读到可精确复算的数。',
    )
    return number(new Decimal(raw))
  }
}

// Check only explicit, unambiguous equations. Never infer units, assume a
// rounding convention from prose, or try to interpret code as mathematics.
export function badEquation(text: string) {
  if (!text.includes('=') && !text.includes('＝')) return
  const prose = text
    .slice(0, 64000)
    .replace(/^(?:[ \t]{0,3}>).*$/gm, '\n')
    .replace(
      /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|“[^”\n]*”|「[^」\n]*」|"[^"\n]*"|https?:\/\/[^\s]+/gu,
      '\n',
    )
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .normalize('NFKC')
  // Start at each equals sign and walk a bounded distance backwards.
  // In particular, whitespace in a large preformatted block is cheap.
  for (const m of prose.matchAll(/=[ \t]*(-?\d{1,45}(?:\.\d{1,45})?)(?![\d%=/A-Za-z]|[.,]\d)/gu)) {
    const before = prose.slice(Math.max(0, m.index - 180), m.index)
    const expr = before.match(/[ \t\d.×xX*÷/+()%\-]{3,141}$/u)?.[0]
    if (!expr || expr.length > 140) continue
    const prefix = before.slice(0, -expr.length)
    if (
      (!/^\s/.test(expr) && /(?:[\w+*./-]|\d[,:])$/u.test(prefix)) ||
      /(?:误写|误算|错例|错误示范|原文|错误地写成|反例|incorrect|wrong)\s*[:：]?\s*$/iu.test(prefix)
    )
      continue
    const left = expr.trim()
    let right = m[1]!
    // A worked equation may show intermediate products on the right.
    // Consume the complete side or leave ambiguous prose to the reviewer.
    const from = m.index + m[0].length
    const tail = prose.slice(from, from + 142)
    if (/^[ \t]*[+×xX*÷/\-−]/u.test(tail)) {
      const rest = tail.match(/^[ \t\d.×xX*÷/+()%\-−]+/u)![0]
      if (rest.length >= 141 || /^(?:[A-Za-z]|[.,]\d)/.test(tail.slice(rest.length))) continue
      right += rest.trimEnd().replace(/\.$/, '')
      if (right.length > 140) continue
    }
    if (!/[\d)]\s*[+×xX*÷/]|^\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?$/u.test(left) || /^[-+/*×]/.test(left))
      continue
    try {
      const expected = compute(left)
      const simple = literal.test(right)
      const actual = simple ? right : compute(right)
      if (!literal.test(expected) || !literal.test(actual) || new Decimal(expected).eq(actual)) continue
      if (
        simple &&
        /[÷/]/.test(left) &&
        new Decimal(expected).decimalPlaces(right.split('.')[1]?.length ?? 0).eq(right)
      )
        continue
      return { claim: left + ' = ' + right, expected }
    } catch {
      /* A sentence, time, range or formula outside the grammar. */
    }
  }
}
