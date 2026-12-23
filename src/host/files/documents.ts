import type { Language } from '../../protocol/language.ts'
import {
  coordinates,
  querySize,
  tablePageRows,
  textPageChars,
  type Preview,
  type MatchPage,
  type CellPage,
} from '../../protocol/material.ts'
import { findIn, textPage, type Lookup } from './locate.ts'
import type { PdfChange, PdfPage } from '../../protocol/pdf.ts'
import { languageData } from './ocr.ts'
import { Worker } from 'node:worker_threads'
import { WorkError, check } from '../errors.ts'
import type { Columns } from './tables.ts'
import type { Resource } from '../../protocol/views.ts'
import { readResource } from './resources.ts'
import type { Store } from '../store.ts'

export type DocumentJob = { name: string; bytes: Uint8Array } & (
  | {
      kind: 'report'
      sheet?: string
      region: string
      source: string
      columns?: Columns
      language?: Language
    }
  | {
      kind: 'analysis'
      language?: Language
      spec: import('../../protocol/analysis.ts').Analysis
      source: string
    }
  | { kind: 'adjust'; edit: import('../../protocol/commands.ts').ActionOf<'workbook.adjust'> }
  | { kind: 'ocr'; langPath?: string }
  | { kind: 'office'; format: 'docx' | 'pptx' }
  | { kind: 'office-check' }
  | { kind: 'pdf-page'; page: number }
  | { kind: 'pdf-fill'; edits: PdfChange[] }
  | { kind: 'lookup'; sheet?: string; lookup: Lookup }
  | { kind: 'preview'; sheet?: string; offset: number; limit: number; needle?: string }
)
export type DocumentReply =
  | ReturnType<typeof import('./analysis.ts').analyze>
  | ReturnType<typeof import('./tables.ts').adjustReport>
  | { kind: 'office'; file: Uint8Array }
  | { kind: 'checked' }
  | PdfPage
  | Awaited<ReturnType<typeof import('./pdf.ts').fillPdf>>
  | {
      kind: 'report'
      file: Uint8Array
      summary: ReturnType<typeof import('./tables.ts').summarize>['summary']
      groups: ReturnType<typeof import('./tables.ts').summarize>['groups']
    }
  | Preview
  | MatchPage
  | CellPage

const workerUrl = new URL(
  import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js',
  import.meta.url,
)
let running = 0
const waiters: (() => void)[] = []
async function processDocument(job: DocumentJob) {
  check(waiters.length < 6, 'document_busy', '正在处理多份文件，请稍后再试', 429)
  if (running >= 2) await new Promise<void>((resume) => waiters.push(resume))
  else running++
  let data: ReturnType<typeof languageData> | undefined
  try {
    if (job.kind === 'ocr') {
      data = languageData()
      job.langPath = data.dir
    }
    const worker = new Worker(workerUrl, {
      workerData: job,
      resourceLimits: { maxOldGenerationSizeMb: 256 },
      env: {},
      execArgv: [],
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await new Promise<DocumentReply>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new WorkError('document_timeout', '读取超时，请拆分文档后再试', 422)),
          20000,
        )
        worker.once('message', (response: DocumentReply | { kind: 'error'; message: string }) => {
          if (response.kind === 'error') reject(new WorkError('bad_document', response.message, 422))
          else resolve(response)
        })
        worker.once('error', reject)
        worker.once('exit', () => reject(new WorkError('document_exit', '文档解析被中止', 422)))
      })
    } finally {
      clearTimeout(timer)
      await worker.terminate()
    }
  } finally {
    const next = waiters.shift()
    if (next) next()
    else running--
    data?.dispose()
  }
}
const cache = new WeakMap<Store, Map<string, Promise<Extract<DocumentReply, { kind: 'text' }>>>>()
async function readImage(db: Store, ref: Resource) {
  let entries = cache.get(db)
  if (!entries) {
    entries = new Map()
    cache.set(db, entries)
  }
  const previous = entries.get(ref.hash)
  if (previous) return previous
  if (entries.size >= 16) entries.delete(entries.keys().next().value!)
  const request = processDocument({ kind: 'ocr', name: ref.name, bytes: readResource(db, ref) }).then(
    (data) => {
      check(data.kind === 'text', 'unexpected', '没有识别出文字')
      return data
    },
  )
  entries.set(ref.hash, request)
  try {
    return await request
  } catch (error) {
    if (entries.get(ref.hash) === request) entries.delete(ref.hash)
    throw error
  }
}
export async function preview(
  db: Store,
  ref: Resource,
  offset = 0,
  limit?: number,
  sheet?: string,
  needle?: string,
) {
  const table = /\.(csv|tsv|xlsx)$/i.test(ref.name)
  const size = limit ?? (table ? tablePageRows : textPageChars)
  check(
    Number.isSafeInteger(offset) &&
      offset >= 0 &&
      Number.isSafeInteger(size) &&
      size > 0 &&
      size <= (table ? 500 : 120000),
    'bad_page',
    '预览范围无效',
    400,
  )
  if (ref.mime.startsWith('image/')) {
    const recognized = await readImage(db, ref)
    return { ...textPage(recognized.text, offset, size), confidence: recognized.confidence }
  }
  const bytes = readResource(db, ref)
  if (!table && ref.mime.startsWith('text/') && bytes.length < 500000) {
    return textPage(new TextDecoder().decode(bytes), offset, size)
  }
  const result = await processDocument({
    kind: 'preview',
    needle,
    name: ref.name,
    bytes,
    offset,
    limit: size,
    sheet,
  })
  check(result.kind === 'text' || result.kind === 'table', 'unexpected', '无法预览文档')
  return result
}
export async function locate(
  db: Store,
  ref: Resource,
  {
    query,
    cell,
    sheet,
    offset = 0,
  }: { query?: string; cell?: string; sheet?: string; offset?: number },
) {
  const table = /\.(csv|tsv|xlsx)$/i.test(ref.name)
  check(
    !sheet || (/\.xlsx$/i.test(ref.name) && sheet.length <= 100),
    'bad_sheet',
    '只有 XLSX 支持选择工作表',
    400,
  )
  check(Number.isSafeInteger(offset) && offset >= 0, 'bad_page', '查询范围无效', 400)
  let lookup: Lookup
  if (cell !== undefined) {
    check(query === undefined, 'conflict', '查找关键词和读取单元格需要分两次进行', 400)
    check(
      table && cell.length <= 9 && coordinates(cell),
      'bad_cell',
      '请使用 A1 格式指定表格中的单元格',
      400,
    )
    lookup = { cell, offset }
  } else {
    check(
      query && query.length <= querySize && query.trim() && query.isWellFormed(),
      'bad_query',
      '请输入 1 至 ' + querySize + ' 个字符的查找内容',
      400,
    )
    check(!ref.mime.startsWith('video/'), 'bad_media', '视频不支持文字查找', 422)
    lookup = { query, offset }
    if (ref.mime.startsWith('image/')) {
      const recognized = await readImage(db, ref)
      return findIn([{ text: recognized.text }], lookup, '在本机识别结果中查找，重要数字请核对原图。')
    }
  }
  const bytes = readResource(db, ref)
  if (!table && ref.mime.startsWith('text/') && bytes.length < 500000 && 'query' in lookup)
    return findIn([{ text: new TextDecoder().decode(bytes) }], lookup)
  const result = await processDocument({ kind: 'lookup', lookup, sheet, name: ref.name, bytes })
  check(result.kind === 'matches' || result.kind === 'cell', 'unexpected', '无法定位原文')
  return result
}
export async function tabulate(
  db: Store,
  ref: Resource,
  spec: import('../../protocol/analysis.ts').Analysis,
  language?: Language,
) {
  check(/\.(xlsx|csv|tsv)$/i.test(ref.name), 'format', '请选择 CSV、TSV 或 XLSX 表格')
  const data = await processDocument({
    kind: 'analysis',
    language,
    name: ref.name,
    bytes: readResource(db, ref),
    source: ref.name + ' · ' + ref.hash.slice(0, 10),
    spec,
  })
  check(data.kind === 'analysis', 'unexpected', '无法生成统计')
  return data
}

export async function report(
  db: Store,
  ref: Resource,
  region = '',
  columns?: Columns,
  sheet?: string,
  language?: Language,
) {
  const bytes = readResource(db, ref)
  const data = await processDocument({
    kind: 'report',
    language,
    name: ref.name,
    bytes,
    region,
    sheet,
    columns,
    source: ref.name + ' · ' + ref.hash.slice(0, 10),
  })
  check(data.kind === 'report', 'unexpected', '无法生成报表')
  return data
}

export async function recalculate(
  db: Store,
  ref: Resource,
  edit: import('../../protocol/commands.ts').ActionOf<'workbook.adjust'>,
) {
  const result = await processDocument({
    kind: 'adjust',
    edit,
    name: ref.name,
    bytes: readResource(db, ref),
  })
  check(result.kind === 'adjusted', 'unexpected', '无法复算工作簿')
  return result
}

export async function renderOffice(name: string, bytes: Uint8Array, format: 'docx' | 'pptx') {
  const result = await processDocument({ kind: 'office', name, bytes, format })
  check(result.kind === 'office', 'unexpected', '无法排版文档')
  return result.file
}
export async function checkOffice(db: Store, ref: Resource) {
  const result = await processDocument({
    kind: 'office-check',
    name: ref.name,
    bytes: readResource(db, ref),
  })
  check(result.kind === 'checked', 'unexpected', '无法校验排版')
}

export async function pdfPage(db: Store, ref: Resource, page: number) {
  check(ref.mime === 'application/pdf', 'bad_pdf', '请选择 PDF 文件')
  const data = await processDocument({
    kind: 'pdf-page',
    name: ref.name,
    bytes: readResource(db, ref),
    page,
  })
  check(data.kind === 'pdf-page', 'unexpected', '无法显示 PDF 页面')
  return data
}

export async function fillForm(db: Store, ref: Resource, edits: PdfChange[]) {
  check(ref.mime === 'application/pdf', 'bad_pdf', '请选择 PDF 文件')
  const data = await processDocument({
    kind: 'pdf-fill',
    name: ref.name,
    bytes: readResource(db, ref),
    edits,
  })
  check(data.kind === 'pdf-filled', 'unexpected', '无法填写 PDF')
  return data
}

export function filledName(name: string) {
  const copy = name.replace(/(?: · 已填写)?\.pdf$/i, ' · 已填写.pdf')
  return Buffer.byteLength(copy) <= 240 ? copy : name
}
