import { tr } from './i18n/conversation.ts'
import { useLanguage } from './i18n/language.ts'
import { Fragment, memo, useContext, useState, type ReactNode } from 'react'
import { InlineFiles } from './ReadingLinks.tsx'
import { decodeNamedCharacterReference } from 'decode-named-character-reference'
import type { Token, MarkedToken, Tokens } from 'marked'
import { streamParser } from './markdown-stream.ts'

// Marked resolves numeric entities. Named references are left in text
// tokens. Only alphanumeric names can enter the entity decoder.
function decode(value: string) {
  return value.includes('&')
    ? value.replace(
        /&([A-Za-z][A-Za-z0-9]{1,31});/g,
        (raw, name: string) => decodeNamedCharacterReference(name) || raw,
      )
    : value
}

function InlineCode({ value }: { value: string }) {
  const reference = useContext(InlineFiles)
  return reference?.(value) ?? <code>{value}</code>
}

function row(cells: Tokens.TableCell[], depth: number) {
  return cells.map((cell, i) => {
    const Cell = cell.header ? 'th' : 'td'
    return (
      <Cell key={i} align={cell.align ?? undefined}>
        {nested(cell.tokens, depth)}
      </Cell>
    )
  })
}
function nested(tokens: Token[], depth: number): ReactNode {
  if (depth > 48) return tokens.map((t) => t.raw).join('')
  return (tokens as MarkedToken[]).map((token, i) => (
    <Fragment key={i}>{render(token, depth + 1)}</Fragment>
  ))
}

// No renderer interprets HTML. Text, code, file references and image
// descriptions stay local. Only explicit external links become anchors.
function render(t: MarkedToken, depth: number): ReactNode {
  switch (t.type) {
    case 'space':
    case 'def':
      return null
    case 'br':
      return <br />
    case 'hr':
      return <hr />
    case 'heading': {
      const Heading = (['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const)[t.depth - 1] ?? 'h6'
      return <Heading>{nested(t.tokens, depth)}</Heading>
    }
    case 'paragraph':
      return <p>{nested(t.tokens, depth)}</p>
    case 'blockquote':
      return <blockquote>{nested(t.tokens, depth)}</blockquote>
    case 'strong':
      return <strong>{nested(t.tokens, depth)}</strong>
    case 'em':
      return <em>{nested(t.tokens, depth)}</em>
    case 'del':
      return <del>{nested(t.tokens, depth)}</del>
    case 'code':
      return (
        <pre>
          <code>{t.text}</code>
        </pre>
      )
    case 'codespan':
      return <InlineCode value={t.text} />
    case 'html':
      return t.raw
    case 'image':
      return <span>{decode(t.text) || tr('图片')}</span>
    case 'link': {
      const href = t.autolink ? t.href : decode(t.href)
      const label = t.autolink ? (
        t.text
      ) : (
        <InlineFiles.Provider value={undefined}>{nested(t.tokens, depth)}</InlineFiles.Provider>
      )
      return /^(?:https?:\/\/|mailto:)/i.test(href) ? (
        <a href={href} rel="noreferrer noopener" target="_blank" title={t.title ?? undefined}>
          {label}
        </a>
      ) : (
        <span>{label}</span>
      )
    }
    case 'checkbox':
      return <input type="checkbox" checked={t.checked} disabled />
    case 'list':
      return t.ordered ? (
        <ol start={t.start || 1}>{nested(t.items, depth)}</ol>
      ) : (
        <ul>{nested(t.items, depth)}</ul>
      )
    case 'list_item':
      return <li>{nested(t.tokens, depth)}</li>
    case 'table':
      return (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>{row(t.header, depth)}</tr>
            </thead>
            <tbody>
              {t.rows.map((cells, i) => (
                <tr key={i}>{row(cells, depth)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'escape':
      return t.text
    case 'text':
      return t.tokens?.length ? nested(t.tokens, depth) : decode(t.text)
  }
}

const Block = memo(function Block({ token }: { token: MarkedToken }) {
  useLanguage()
  return render(token, 0)
})
export default memo(function Markdown({
  text,
  streaming = false,
}: {
  text: string
  streaming?: boolean
}) {
  const [parse] = useState(streamParser)
  const tokens = parse(text, streaming)
  return (
    <div className="prose">
      {tokens.map((token, i) => (
        <Block key={i} token={token} />
      ))}
    </div>
  )
})
