import { marked, type MarkedToken } from 'marked'

/** One parser per mounted answer. A real block boundary in the lexer's
 * output is safer than splitting blank lines inside a fence, list or table.
 * Keep two blocks open. Reference definitions and HTML can change the
 * interpretation of earlier text, so always lex those documents as a unit. */
export function streamParser() {
  let previous = '',
    prefix: MarkedToken[] = [],
    offset = 0
  return (input: string, streaming: boolean) => {
    const text = input.replace(/\r\n?/g, '\n')
    const canAppend = streaming && !text.includes(']:') && !/<[a-zA-Z/!?]/.test(text)
    if (!canAppend || !text.startsWith(previous)) {
      previous = ''
      prefix = []
      offset = 0
    }
    const tail = marked.lexer(text.slice(offset), { gfm: true }) as MarkedToken[]
    const tokens = prefix.concat(tail)
    if (canAppend) {
      previous = text
      let blocks = 0,
        cut = 0
      for (let i = tail.length - 1; i >= 0; i--) {
        const token = tail[i]!
        if (token.type === 'space') {
          if (blocks >= 2 && /\n[ \t]*\n/.test(token.raw)) {
            cut = i + 1
            break
          }
        } else if (token.type !== 'def') blocks++
      }
      if (cut) {
        const stable = tail.slice(0, cut)
        const raw = stable.map((t) => t.raw).join('')
        if (text.startsWith(raw, offset)) {
          offset += raw.length
          prefix = prefix.concat(stable)
        }
      }
    }
    return tokens
  }
}
