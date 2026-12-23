import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx'
import type { Outline, ParagraphBlock, Span, TableBlock } from '../markdown.ts'

const ink = '192F38',
  brand = '136C61'
const font = { ascii: 'Aptos', hAnsi: 'Aptos', eastAsia: '微软雅黑' }
const border = { style: BorderStyle.SINGLE, size: 4, color: 'DCE6E4' }
function runs(parts: Span[], style: { color?: string; size?: number; bold?: boolean } = {}) {
  return parts.flatMap((s) =>
    s.text.split(/\r?\n/).map(
      (text, i) =>
        new TextRun({
          text,
          break: i ? 1 : undefined,
          font: s.mono ? { ...font, ascii: 'Consolas', hAnsi: 'Consolas' } : font,
          size: style.size ?? (s.mono ? 20 : 22),
          color: style.color ?? ink,
          bold: style.bold || s.strong,
          italics: s.em,
          strike: s.strike,
        }),
    ),
  )
}

function paragraph(block: ParagraphBlock) {
  const heading = block.kind === 'heading',
    major = heading && (block.level ?? 2) <= 2
  const code = block.kind === 'code',
    quote = block.kind === 'quote'
  const ordered = block.kind === 'number'
  return new Paragraph({
    heading: heading ? (major ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3) : undefined,
    keepNext: heading,
    keepLines: heading,
    spacing: { before: heading ? 230 : 50, after: heading ? 140 : 100, line: 340 },
    ...(block.kind === 'bullet' ? { bullet: { level: 0 } } : {}),
    indent: quote ? { left: 280, right: 180 } : ordered ? { left: 510, hanging: 510 } : undefined,
    border: quote
      ? { left: { style: BorderStyle.SINGLE, size: 22, color: brand, space: 9 } }
      : undefined,
    shading: code ? { fill: 'F2F5F6' } : undefined,
    children: runs(ordered ? [{ text: String(block.number) + '. ' }, ...block.runs] : block.runs, {
      size: major ? 31 : heading ? 26 : code ? 20 : 22,
      bold: heading,
      color: major || quote ? brand : ink,
    }),
  })
}
function table(block: TableBlock) {
  const n = block.rows[0]!.length
  const width = 9220
  return new Table({
    layout: TableLayoutType.FIXED,
    width: { type: WidthType.DXA, size: width },
    columnWidths: Array.from({ length: n }, () => Math.floor(width / n)),
    borders: {
      top: border,
      bottom: border,
      left: border,
      right: border,
      insideHorizontal: border,
      insideVertical: border,
    },
    margins: { top: 100, bottom: 100, left: 120, right: 120 },
    rows: block.rows.map(
      (row, i) =>
        new TableRow({
          tableHeader: i === 0,
          children: row.map(
            (cell) =>
              new TableCell({
                verticalAlign: VerticalAlign.CENTER,
                width: { type: WidthType.DXA, size: Math.floor(width / n) },
                shading: { fill: i === 0 ? brand : i % 2 === 0 ? 'EEF5F3' : 'FFFFFF' },
                children: [
                  new Paragraph({
                    spacing: { line: 290, after: 0 },
                    children: runs(cell, {
                      color: i === 0 ? 'FFFFFF' : ink,
                      bold: i === 0,
                      size: n > 7 ? 18 : 20,
                    }),
                  }),
                ],
              }),
          ),
        }),
    ),
  })
}

export async function word({ title, blocks }: Outline) {
  const children: (Paragraph | Table)[] = [
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      keepNext: true,
      spacing: { before: 80, after: 320 },
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, space: 10, color: brand } },
      children: runs([{ text: title }], { bold: true, size: 45 }),
    }),
  ]
  for (const block of blocks) {
    if (block.kind === 'table')
      children.push(table(block), new Paragraph({ spacing: { after: 0, line: 90 } }))
    else if (block.kind === 'break')
      children.push(new Paragraph({ border: { bottom: border }, spacing: { after: 100, line: 100 } }))
    else children.push(paragraph(block))
  }
  const doc = new Document({
    creator: 'CogineWork',
    title,
    styles: { default: { document: { run: { font, size: 22, color: ink } } } },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1240, bottom: 1260, left: 1343, right: 1343 },
          },
        },
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({
                    font,
                    size: 18,
                    color: '5C7478',
                    children: [PageNumber.CURRENT, '  /  ', PageNumber.TOTAL_PAGES],
                  }),
                ],
              }),
            ],
          }),
        },
        children,
      },
    ],
  })
  return new Uint8Array(await Packer.toBuffer(doc))
}
