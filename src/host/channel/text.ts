import { blocksOf, plain } from '../files/markdown.ts'

// Both transports use plain text. Preserve the original on the workbench.
// Bound parsing work and truncate after formatting so syntax does not
// consume the delivery budget or split a code point at the end.
export function channelText(markdown: string) {
  let text = markdown.slice(0, 16000)
  try {
    const lines: string[] = []
    for (const block of blocksOf(text)) {
      if (block.kind === 'table') {
        for (const row of block.rows) lines.push(row.map(plain).join(' · '))
      } else if (block.kind === 'break') lines.push('——')
      else {
        const prefix =
          block.kind === 'bullet'
            ? '• '
            : block.kind === 'number'
              ? block.number + '. '
              : block.kind === 'quote'
                ? '› '
                : ''
        lines.push(prefix + plain(block.runs))
      }
      if (block.kind !== 'bullet' && block.kind !== 'number') lines.push('')
    }
    text = lines.join('\n').trim() || text
  } catch {
    // Complex or incomplete Markdown can still be read as plain text.
  }
  if (text.length <= 3950 && markdown.length <= 16000) return text
  const prefix = text
    .slice(0, 3900)
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd()
  return prefix + '\n…完整结果请回到工作台查看。'
}
