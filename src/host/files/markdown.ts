import { marked, type MarkedToken, type Token } from 'marked'
import { check } from '../errors.ts'

export type Span = { text: string; strong?: boolean; em?: boolean; mono?: boolean; strike?: boolean }
export type ParagraphBlock = {
  kind: 'heading' | 'paragraph' | 'bullet' | 'number' | 'quote' | 'code'
  runs: Span[]
  level?: number
  number?: number
}
export type TableBlock = { kind: 'table'; rows: Span[][][] }
export type Block = ParagraphBlock | TableBlock | { kind: 'break' }
export type Outline = { title: string; blocks: Block[] }
export const plain = (spans: Span[]) => spans.map((s) => s.text).join('')

function inline(tokens: Token[], style: Omit<Span, 'text'> = {}, depth = 0): Span[] {
  check(depth < 30, 'nesting', '文档嵌套过深，请简化排版')
  const runs: Span[] = []
  for (const t of tokens as MarkedToken[]) {
    const add = (text: string) => {
      if (text) runs.push({ ...style, text })
    }
    switch (t.type) {
      case 'strong':
      case 'em':
      case 'del':
        runs.push(
          ...inline(t.tokens, { ...style, [t.type === 'del' ? 'strike' : t.type]: true }, depth + 1),
        )
        break
      case 'codespan':
        runs.push({ ...style, mono: true, text: t.text })
        break
      case 'br':
        add('\n')
        break
      case 'space':
        add('\n')
        break
      case 'checkbox':
        add(t.checked ? '☑ ' : '☐ ')
        break
      case 'text':
      case 'paragraph':
        if (t.tokens?.length) runs.push(...inline(t.tokens, style, depth + 1))
        else add(t.text)
        break
      case 'link':
        add(t.text === t.href ? t.text : t.text + ' (' + t.href + ')')
        break
      // Export never downloads linked resources or reads paths from Markdown.
      case 'image':
        add(t.raw)
        break
      case 'escape':
        add(t.text)
        break
      default:
        add(t.raw)
    }
  }
  return runs
}

// Some models omit GFM's separator row. Keep this fallback deliberately narrow:
// complete, rectangular pipe paragraphs only, never code blocks or prose with pipes.
function bareTable(text: string): TableBlock | undefined {
  if (!text.startsWith('|') || !text.includes('\n') || text.includes('\\') || text.includes('`')) return
  const rows = text.split('\n').map((s) => s.trim().split('|'))
  const columns = rows[0]!.length - 2
  if (columns < 2 || rows.some((r) => r.length !== columns + 2 || r[0] || r.at(-1))) return
  if (rows[0]!.slice(1, -1).some((cell) => !cell.trim())) return
  if (columns > 12 || columns * rows.length > 4000) return
  return {
    kind: 'table',
    rows: rows.map((row) => row.slice(1, -1).map((c) => inline(marked.Lexer.lexInline(c.trim())))),
  }
}

export function blocksOf(text: string): Block[] {
  const body = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim()
  check(body && body.length <= 180000, 'size', 'Office 排版需要 1 至 18 万字符的正文，请分册处理')
  const blocks: Block[] = []
  let cells = 0
  for (const t of marked.lexer(body, { gfm: true }) as MarkedToken[]) {
    switch (t.type) {
      case 'space':
      case 'def':
        break
      case 'hr':
        blocks.push({ kind: 'break' })
        break
      case 'heading':
        blocks.push({ kind: 'heading', level: t.depth, runs: inline(t.tokens) })
        break
      case 'paragraph': {
        const table = bareTable(t.text)
        if (table) {
          cells += table.rows.length * table.rows[0]!.length
          check(cells <= 4000, 'size', '表格共最多 4000 个单元格，请拆分后再试')
          blocks.push(table)
        } else blocks.push({ kind: 'paragraph', runs: inline(t.tokens) })
        break
      }
      case 'code':
        blocks.push({ kind: 'code', runs: [{ text: t.text, mono: true }] })
        break
      case 'blockquote':
        blocks.push({ kind: 'quote', runs: inline(t.tokens) })
        break
      case 'list':
        t.items.forEach((item, index) =>
          blocks.push({
            kind: t.ordered ? 'number' : 'bullet',
            number: t.ordered ? Number(t.start) + index : undefined,
            runs: inline(item.tokens),
          }),
        )
        break
      case 'table': {
        cells += t.header.length * (t.rows.length + 1)
        check(
          t.header.length <= 12 && cells <= 4000,
          'size',
          '表格最多 12 列、共 4000 个单元格，请拆分后再试',
        )
        blocks.push({
          kind: 'table',
          rows: [t.header, ...t.rows].map((row) => row.map((c) => inline(c.tokens))),
        })
        break
      }
      default:
        blocks.push({ kind: 'paragraph', runs: [{ text: t.raw }] })
    }
  }
  check(blocks.length && blocks.length <= 3000, 'size', '请输入正文，最多 3000 个段落')
  return blocks
}

export function outline(name: string, text: string): Outline {
  const blocks = blocksOf(text)
  const first = blocks[0]!
  const title =
    first.kind === 'heading' && first.level === 1
      ? plain(first.runs)
      : name.replace(/\.(?:docx|pptx|md|txt)$/i, '')
  if (first.kind === 'heading' && first.level === 1) blocks.shift()
  return { title: title.trim() || '工作记录', blocks }
}
