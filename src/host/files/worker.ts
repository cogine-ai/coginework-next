import { parentPort, workerData } from 'node:worker_threads'
import { extname } from 'node:path'
import { adjustReport, workbookData, parseTable, summarize, workbook, officeParts } from './tables.ts'
import { check, WorkError } from '../errors.ts'
import { findIn, lookupTable, tablePage, textPage } from './locate.ts'
import type { DocumentJob, DocumentReply } from './documents.ts'

function entity(value: string, code: string) {
  const named: Record<string, string> = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' }
  if (!code.startsWith('#')) return named[code] ?? value
  const n = code.startsWith('#x') ? parseInt(code.slice(2), 16) : Number(code.slice(1))
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : value
}

function checkOffice(bytes: Uint8Array, ext: string) {
  const main =
    ext === '.docx' ? 'word/document.xml' : ext === '.pptx' ? 'ppt/presentation.xml' : 'xl/workbook.xml'
  const member = ext === '.pptx' ? /^ppt\/slides\/slide\d+\.xml$/ : /^xl\/worksheets\/sheet\d+\.xml$/
  const files = officeParts(
    bytes,
    (s) => s === '[Content_Types].xml' || s === main || (ext !== '.docx' && member.test(s)),
  )
  const root = ext === '.docx' ? 'document' : ext === '.pptx' ? 'presentation' : 'workbook'
  check(
    files[main] &&
      new RegExp('<(?:[\\w-]+:)?' + root + '[\\s>]').test(files[main]!) &&
      files['[Content_Types].xml']?.includes(main) &&
      (ext === '.docx' || Object.keys(files).some((s) => member.test(s))),
    'bad_document',
    '编辑结果缺少正文、幻灯片或工作表，请下载后检查',
  )
}

function textOf(bytes: Uint8Array, ext: string) {
  if (ext === '.docx' || ext === '.pptx') {
    const parts = officeParts(
      bytes,
      (s) => s === 'word/document.xml' || /^ppt\/slides\/slide\d+\.xml$/.test(s),
    )
    return Object.keys(parts)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .map((name) =>
        parts[name]!.replace(/<\/(?:w|a):p>/g, '\n')
          .replace(/<[^>]+>/g, '')
          .replace(/&(amp|lt|gt|quot|apos|#\d+|#x[a-fA-F0-9]+);/g, entity),
      )
      .join('\n\n')
  }
  check(!bytes.subarray(0, 4000).includes(0), 'not_text', '此格式仅支持下载原件', 422)
  return new TextDecoder().decode(bytes)
}

async function run(job: DocumentJob): Promise<DocumentReply> {
  if (job.kind === 'pdf-page') return (await import('./pdf.ts')).renderPdfPage(job.bytes, job.page)
  if (job.kind === 'pdf-fill') return (await import('./pdf.ts')).fillPdf(job.bytes, job.edits)
  const ext = extname(job.name).toLowerCase()
  if (job.kind === 'office') {
    const { outline } = await import('./markdown.ts')
    const doc = outline(job.name, new TextDecoder('utf-8', { fatal: true }).decode(job.bytes))
    const file =
      job.format === 'docx'
        ? await (await import('./office/word.ts')).word(doc)
        : await (await import('./office/slides.ts')).slides(doc)
    checkOffice(file, '.' + job.format)
    return { kind: 'office', file }
  }
  if (job.kind === 'office-check') {
    checkOffice(job.bytes, ext)
    return { kind: 'checked' }
  }
  if (job.kind === 'ocr') {
    const { recognize } = await import('./ocr.ts')
    const data = await recognize(job.bytes, job.langPath!)
    return { kind: 'text', ...data, count: data.text.length, offset: 0 }
  }
  if (job.kind === 'adjust') return adjustReport(job.bytes, job.edit)
  if (job.kind === 'analysis') {
    const selected =
      ext === '.xlsx'
        ? workbookData(job.bytes, job.spec.sheet)
        : { rows: parseTable(job.name, job.bytes, job.spec.sheet) }
    if ('sheets' in selected && selected.sheets && selected.sheets.length > 1)
      check(
        job.spec.sheet,
        'choose_sheet',
        '这份文件有多张表。请打开原件，选定工作表后在「分组统计」中套用方法，或提供 sheet 参数。可选 ' +
          selected.sheets.slice(0, 8).join('、'),
        422,
      )
    const { analyze } = await import('./analysis.ts')
    return analyze(selected.rows, { ...job.spec, sheet: selected.sheet }, job.source, job.language)
  }
  if (job.kind === 'report') {
    const tab =
      ext === '.xlsx'
        ? workbookData(job.bytes, job.sheet)
        : { rows: parseTable(job.name, job.bytes, job.sheet) }
    const data = summarize(tab.rows, job.region, job.columns)
    const file = workbook(data, job.source + (tab.sheet ? ' · ' + tab.sheet : ''), job.language)
    return { kind: 'report', file, summary: data.summary, groups: data.groups }
  }
  if (['.csv', '.tsv', '.xlsx'].includes(ext)) {
    const table =
      ext === '.xlsx'
        ? workbookData(job.bytes, job.sheet)
        : { rows: parseTable(job.name, job.bytes, job.sheet) }
    return job.kind === 'lookup'
      ? lookupTable(table, job.lookup)
      : tablePage(table, job.offset, job.limit, job.needle)
  }
  if (ext === '.pdf') {
    const { parts, notice } = await (await import('./pdf.ts')).pdfText(job.bytes)
    if (job.kind === 'lookup') {
      check('query' in job.lookup, 'bad_cell', '此文件没有单元格', 422)
      return findIn(parts, job.lookup, notice)
    }
    return { ...textPage(parts.map((p) => p.text).join(''), job.offset, job.limit), notice }
  }
  const text = textOf(job.bytes, ext)
  if (job.kind === 'lookup') {
    check('query' in job.lookup, 'bad_cell', '此文件没有单元格', 422)
    return findIn([{ text }], job.lookup)
  }
  return textPage(text, job.offset, job.limit)
}
if (parentPort)
  run(workerData as DocumentJob).then(
    (result) => parentPort!.postMessage(result),
    (error) => {
      parentPort!.postMessage({
        kind: 'error',
        message: error instanceof WorkError ? error.message : '文档格式无效、已加密或无法读取',
      })
    },
  )
