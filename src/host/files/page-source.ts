import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

// Inspect immutable local HTML without executing it. Unsupported or changing
// shapes require an explicit reader decision before use by a new edition.
export function pageSource(source: string) {
  const scripts: string[] = []
  const fields: string[] = []
  const startup: string[] = []
  const ids: string[] = []
  const pieces: string[] = []
  let cursor = 0
  const raw = /<\/(style|script|template)\s*>/gi
  while (cursor < source.length) {
    const at = source.indexOf('<', cursor)
    if (at < 0) {
      pieces.push(source.slice(cursor))
      break
    }
    pieces.push(source.slice(cursor, at))
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at + 4)
      if (end < 0) break
      cursor = end + 3
      continue
    }
    if (!/[a-z!/?]/i.test(source[at + 1] ?? '')) {
      cursor = at + 1
      continue
    }
    let quote = ''
    cursor = at + 1
    for (; cursor < source.length; cursor++) {
      const c = source[cursor]!
      if (quote) {
        if (c === quote) quote = ''
      } else if (c === '"' || c === "'") quote = c
      else if (c === '>') {
        cursor++
        break
      }
    }
    const tag = source.slice(at, cursor)
    if (/^<[a-z]/i.test(tag)) {
      const attrs = tag.match(
        /(?<=\s)(?:aria-label|name|data-unit|id|placeholder|value|type|on[a-z]+)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
      )
      if (attrs?.length) fields.push(tag.match(/^<[a-z0-9-]+/i)?.[0] + ' ' + attrs.join(' '))
      for (const attr of attrs ?? []) {
        const id = /^id\s*=\s*["']?([^\s'">]+)/i.exec(attr)?.[1]
        if (id) ids.push(id)
        // Unlike an explicit click, focus, error and load handlers can
        // fire before the reader has seen the result.
        if (/^on(?!click\s*=)/i.test(attr)) startup.push(attr)
      }
    }
    const block = /^<(style|script|template)(?=[\s>])/i.exec(source.slice(at, at + 11))?.[1]
    if (block) {
      raw.lastIndex = cursor
      let end
      do {
        end = raw.exec(source)
      } while (end && end[1]?.toLowerCase() !== block.toLowerCase())
      if (!end) break
      const rawText = source.slice(cursor, end.index)
      if (block.toLowerCase() === 'script') scripts.push(rawText)
      if (block.toLowerCase() === 'style')
        for (const m of rawText.matchAll(/(?:^|[{;])\s*content\s*:\s*([^;}]{1,160})/gi))
          startup.push(m[0])
      cursor = raw.lastIndex
    }
  }
  const labels = pieces.map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean)
  const text = labels
    .join(' ')
    .replace(/&(?:nbsp|#160|#xA0);/gi, ' ')
    .replace(/&#(?:37|x25);/gi, '%')
  return { text, labels, fields, scripts, ids, startup }
}

type PageSource = ReturnType<typeof pageSource>

function retained(older: string[], current: string[]) {
  let i = 0
  for (const item of current) if (item === older[i]) i++
  return i === older.length
}

// Recognise fixed storage names, including a local constant. Computed keys
// and changes to read logic are intentionally not certified by this test.
function reads(page: PageSource) {
  const code = page.scripts.concat(page.fields).join('\n')
  const bindings = new Map<string, string>()
  for (const [, name, key] of code.matchAll(/\bconst\s+(\w+)\s*=\s*['"]([^'"\n\\]{1,256})['"]/g))
    bindings.set(name!, key!)
  const keys = new Set<string>()
  const access =
    /\blocalStorage\s*(?:\.\s*getItem\s*\(\s*(?:["']([^"'\n\\]+)["']|(\w+))\s*\)|\[\s*['"]([^'"\n\\]+)['"]\s*\]|\.\s*(\w+))/g
  for (const [, quote, binding, bracket, dot] of code.matchAll(access)) {
    const key = quote ?? bracket ?? (binding ? bindings.get(binding) : dot)
    if (key && !['setItem', 'removeItem', 'clear', 'key', 'length', 'getItem'].includes(key))
      keys.add(key)
  }
  return keys
}

type Statement = import('acorn').Program['body'][number]

// Preserve existing executable statements exactly. New functions and click
// handlers on new buttons do not run at startup. Other additions, including
// writes on load, require a choice. Parse only, never execute a user script.
function extra(stmt: Statement, previous: string, freshIds: Set<string>) {
  if (stmt.type === 'EmptyStatement') return true
  if (stmt.type === 'FunctionDeclaration')
    return !!stmt.id && !/^on/i.test(stmt.id.name) && !previous.includes(stmt.id.name)
  if (stmt.type !== 'ExpressionStatement' || stmt.expression.type !== 'AssignmentExpression')
    return false
  const { left, right, operator } = stmt.expression
  if (
    operator !== '=' ||
    left.type !== 'MemberExpression' ||
    left.computed ||
    left.property.type !== 'Identifier' ||
    left.property.name !== 'onclick' ||
    !['FunctionExpression', 'ArrowFunctionExpression'].includes(right.type)
  )
    return false
  const target = left.object
  if (
    target.type !== 'CallExpression' ||
    target.arguments.length !== 1 ||
    target.callee.type !== 'MemberExpression'
  )
    return false
  const { object, property } = target.callee
  const id = target.arguments[0]
  if (
    object.type !== 'Identifier' ||
    object.name !== 'document' ||
    property.type !== 'Identifier' ||
    target.callee.computed ||
    id?.type !== 'Literal' ||
    typeof id.value !== 'string'
  )
    return false
  return property.name === 'getElementById'
    ? freshIds.has(id.value)
    : property.name === 'querySelector' && id.value.startsWith('#') && freshIds.has(id.value.slice(1))
}

function startupRetained(before: PageSource, after: PageSource) {
  if (before.scripts.length !== after.scripts.length) return false
  if (before.scripts.every((s, i) => s === after.scripts[i])) return true
  const previous = before.scripts.join('\n') + '\n' + before.fields.join('\n')
  if (previous.length > 256_000 || after.scripts.join('').length > 256_000) return false
  const original = new Set(before.ids)
  const fresh = new Set(after.ids.filter((id) => !original.has(id)))
  try {
    const { parse } = require('acorn') as typeof import('acorn')
    const body = (s: string) => parse(s, { ecmaVersion: 'latest' }).body
    const raw = (s: string, node: Statement) => s.slice(node.start, node.end).replace(/;$/u, '')
    return before.scripts.every((old, i) => {
      const current = after.scripts[i]!
      if (old === current) return true
      const originals = body(old).map((s) => raw(old, s))
      let at = 0
      for (const stmt of body(current)) {
        if (raw(current, stmt) === originals[at]) at++
        else if (!extra(stmt, previous, fresh)) return false
      }
      return at === originals.length
    })
  } catch {
    return false
  }
}

export function comparePages(previous: string, current: string, stored: string[]) {
  const a = pageSource(previous),
    b = pageSource(current)
  const original = reads(a),
    latest = reads(b)
  const missing = stored.filter((k) => !latest.has(k))
  const added = [...latest].filter((k) => !original.has(k))
  const compatible =
    previous === current ||
    (!missing.length &&
      stored.every((k) => original.has(k)) &&
      retained(a.labels, b.labels) &&
      retained(a.fields, b.fields) &&
      b.ids.length === new Set(b.ids).size &&
      a.startup.length === b.startup.length &&
      retained(a.startup, b.startup) &&
      startupRetained(a, b))
  if (compatible)
    return {
      compatible,
      detail: '上版的进度字段与原有内容仍可沿用。',
      translations: { en: { detail: 'You can reuse the previous fields and saved progress.' } },
    }
  if (
    missing.length === 1 &&
    added.length === 1 &&
    original.has(missing[0]!) &&
    !stored.includes(added[0]!)
  )
    return {
      compatible,
      rename: { from: missing[0]!, to: added[0]! },
      translations: {
        en: {
          detail:
            '“' +
            missing[0]!.slice(0, 80) +
            '” changed to “' +
            added[0]!.slice(0, 80) +
            '”. Check that the meaning and units are the same.',
        },
      },
      detail:
        '字段从「' +
        missing[0]!.slice(0, 80) +
        '」变为「' +
        added[0]!.slice(0, 80) +
        '」。请确认含义和单位一致。',
    }
  if (missing.length)
    return {
      compatible,
      detail: '新版可能不再读取原来的字段，沿用后部分记录可能不会显示。',
      translations: {
        en: {
          detail:
            'The new version may no longer use the old fields. Some saved entries may not appear.',
        },
      },
    }
  const oldLabels = new Set(a.labels),
    newLabels = new Set(b.labels)
  const before = a.labels.find((s) => !newLabels.has(s))?.slice(0, 52)
  const after = b.labels.find((s) => !oldLabels.has(s))?.slice(0, 52)
  const difference = before && after ? '「' + before + '」变为「' + after + '」。' : ''
  return {
    compatible,
    detail: difference + '页面的标注或读写方式有变化，请核对字段含义和单位。',
    translations: {
      en: {
        detail:
          (before && after ? '“' + before + '” changed to “' + after + '”. ' : '') +
          'The labels or data handling have changed. Check field meanings and units.',
      },
    },
  }
}
