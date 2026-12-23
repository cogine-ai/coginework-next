import Pptx from 'pptxgenjs'
import { check } from '../../errors.ts'
import { plain, type Outline, type TableBlock } from '../markdown.ts'

const ink = '162D34',
  brand = '116E62',
  mint = 'B8EFCD',
  subtle = '537069',
  paper = 'FAFCF9'
const fontFace = 'Microsoft YaHei'
const left = 0.87,
  width = 11.59,
  top = 1.77,
  bottom = 6.61
// Leave room for different CJK/Latin font metrics on other systems. No image flattening.
function lines(text: string, limit: number) {
  let line = '',
    n = 0
  const rows: string[] = []
  for (const c of text.replace(/\r\n?/g, '\n')) {
    const size = c === '\t' ? 2.6 : /^[\x20-\x7e]$/.test(c) ? 0.65 : 1.06
    if (c === '\n' || n + size > limit) {
      rows.push(line)
      line = ''
      n = 0
      if (c === '\n') continue
    }
    line += c
    n += size
  }
  rows.push(line)
  return rows
}

export async function slides({ title, blocks }: Outline) {
  // The ESM entry exports the constructor directly. NodeNext also types a CJS default.
  const Deck = typeof Pptx === 'function' ? Pptx : Pptx.default
  const deck = new Deck()
  deck.layout = 'LAYOUT_WIDE'
  deck.author = 'CogineWork'
  deck.title = title
  deck.theme = { headFontFace: fontFace, bodyFontFace: fontFace }
  let page = 0
  const create = (color: string) => {
    check(++page <= 96, 'size', '演示超过 96 页，请分成几份生成')
    const slide = deck.addSlide()
    slide.background = { color }
    return slide
  }
  let slide = create(ink)
  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    slide.addShape(deck.ShapeType.rect, { x, y, w, h, line: { transparency: 100 }, fill: { color } })
  }
  const text = (
    value: string,
    x: number,
    y: number,
    w: number,
    h: number,
    size: number,
    color: string,
    bold = false,
  ) => {
    slide.addText(value, {
      x,
      y,
      w,
      h,
      margin: 0,
      fontFace,
      fontSize: size,
      color,
      bold,
      paraSpaceAfter: 0,
      paraSpaceBefore: 0,
      align: 'left',
      valign: 'middle',
      fit: 'shrink',
    })
  }
  check(lines(title, 17).length <= 5, 'size', '演示标题过长，请用一行一级标题概括')
  rect(left, 1.12, 1.16, 0.065, mint)
  rect(2.15, 1.12, 0.24, 0.065, 'E99968')
  text(title, left, 1.48, 10.2, 4.14, 46, 'FFFFFF', true)
  for (let i = 0; i < 4; i++)
    rect(
      11.34 + i * 0.42,
      3.6 - i * 0.81,
      0.29,
      3.9 + i * 0.81,
      ['255057', '238375', mint, 'EB9D6C'][i]!,
    )
  let heading = title,
    y = bottom,
    started = false
  const begin = () => {
    slide = create(paper)
    rect(left, 0.57, 0.1, 0.59, brand)
    text(heading, left + 0.27, 0.38, width - 0.27, 0.97, 30, ink, true)
    rect(left, 1.42, width, 0.014, 'C7DAD2')
    rect(left, 6.85, width, 0.014, 'C7DAD2')
    text(title, left, 6.94, 10, 0.28, 11, subtle)
    text(String(page).padStart(2, '0'), 12, 6.94, 0.55, 0.28, 12, brand, true)
    started = true
    y = top
  }
  const room = (h: number) => {
    if (!started || y + h > bottom) begin()
  }
  const table = ({ rows }: TableBlock) => {
    const count = rows[0]!.length
    const size = count > 8 ? 11 : count > 5 ? 13 : 16
    const cell = width / count
    const content = rows.map((row) => row.map(plain))
    const heights = content.map(
      (row) =>
        (Math.max(...row.map((value) => lines(value, ((cell - 0.28) * 70) / size).length)) *
          size *
          1.5) /
          72 +
        0.19,
    )
    let index = 1
    do {
      const head = heights[0]!
      const need = head + (heights[index] ?? 0)
      check(need <= bottom - top, 'size', '一个表格行超过整页，请缩短内容或减少列数')
      room(need)
      const first = index
      let h = head
      while (index < content.length && y + h + heights[index]! <= bottom + 0.00001)
        h += heights[index++]!
      const slice = [content[0]!, ...content.slice(first, index)]
      slide.addTable(
        slice.map((row, i) =>
          row.map((value) => ({
            text: value,
            options: {
              fill: { color: i === 0 ? brand : i % 2 ? 'EDF4EF' : 'FFFFFF' },
              color: i === 0 ? 'FFFFFF' : ink,
              bold: i === 0,
            },
          })),
        ),
        {
          x: left,
          y,
          w: width,
          h,
          rowH: [head, ...heights.slice(first, index)],
          colW: Array.from({ length: count }, () => cell),
          autoPage: false,
          fontFace,
          fontSize: size,
          margin: [0.035, 0.1, 0.035, 0.1],
          valign: 'middle',
          align: 'left',
          border: { type: 'solid', pt: 0.65, color: paper },
        },
      )
      y += h + 0.2
    } while (index < rows.length)
  }
  let pending = false
  for (const block of blocks) {
    if (block.kind === 'break') {
      started = false
      continue
    }
    if (block.kind === 'heading' && (block.level ?? 2) <= 2) {
      if (pending) begin()
      heading = plain(block.runs)
      check(lines(heading, 24).length <= 3, 'size', '小节标题过长，请精简后重试')
      pending = true
      started = false
      continue
    }
    pending = false
    if (block.kind === 'table') {
      table(block)
      continue
    }
    const quote = block.kind === 'quote',
      strong = block.kind === 'heading',
      code = block.kind === 'code'
    const marker =
      block.kind === 'number' ? String(block.number) + '.' : block.kind === 'bullet' ? '•' : ''
    const offset = marker ? 0.69 : quote || code ? 0.26 : 0
    const size = strong ? 23 : code ? 16 : quote ? 18 : 20
    const lineH = (size * 1.52) / 72
    const rows = lines(plain(block.runs), ((width - offset - 0.17) * 70) / size)
    let n = 0
    while (n < rows.length) {
      room(Math.min(2, rows.length - n) * lineH + 0.14)
      const count = Math.min(rows.length - n, Math.floor((bottom - y - 0.13) / lineH))
      const h = count * lineH + 0.13
      if (quote || code) {
        rect(left, y, width, h, 'E9F3EE')
        rect(left, y, 0.05, h, brand)
      }
      if (!n && marker) text(marker, left + 0.02, y, 0.6, lineH + 0.13, size, brand, true)
      text(
        rows.slice(n, n + count).join('\n'),
        left + offset,
        y,
        width - offset - 0.08,
        h,
        size,
        quote || strong ? brand : ink,
        strong,
      )
      n += count
      y += h + 0.14
    }
  }
  if (pending) begin()
  const result = await deck.write({ outputType: 'nodebuffer', compression: true })
  check(result instanceof Uint8Array, 'invalid_file', '未能写出演示')
  return new Uint8Array(result)
}
