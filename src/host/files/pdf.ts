import { fileURLToPath } from 'node:url'
import { join, dirname, sep } from 'node:path'
import {
  getDocument,
  AnnotationMode,
  VerbosityLevel,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import { check } from '../errors.ts'
import { fieldFor, widgets, keyFor, valuesOf, normalize } from './pdf-fields.ts'
import { sameValues, type PdfPage, type PdfChange, type PdfField } from '../../protocol/pdf.ts'

const dir = dirname(fileURLToPath(import.meta.resolve('pdfjs-dist/package.json')))
const formPageLimit = 100

async function open<T>(data: Uint8Array, run: (pdf: PDFDocumentProxy) => Promise<T>) {
  const task = getDocument({
    data: new Uint8Array(data),
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    cMapUrl: join(dir, 'cmaps') + sep,
    cMapPacked: true,
    standardFontDataUrl: join(dir, 'standard_fonts') + sep,
    wasmUrl: join(dir, 'wasm') + sep,
    verbosity: VerbosityLevel.ERRORS,
    maxImageSize: 24000000,
    canvasMaxAreaInBytes: 48000000,
    enableXfa: false,
  })
  try {
    return await run(await task.promise)
  } finally {
    await task.destroy()
  }
}
async function limitation(pdf: PDFDocumentProxy) {
  const { info } = (await pdf.getMetadata()) as { info: Record<string, unknown> }
  if (info.IsXFAPresent || info.IsSignaturesPresent || info.EncryptFilterName)
    return '含 XFA、电子签名或加密的 PDF 仅供阅读。'
  if (pdf.numPages > formPageLimit) return '超过 100 页的 PDF 仅供阅读。'
  if (info.IsAcroFormPresent && (await pdf.hasJSActions()))
    return '含动态计算或脚本的表单请用专用阅读器填写。'
}
async function textOf(page: PDFPageProxy) {
  const text = await page.getTextContent()
  return text.items
    .map((x) => ('str' in x ? x.str + (x.hasEOL ? '\n' : ' ') : ''))
    .join('')
    .trimEnd()
}
async function fieldsOn(page: PDFPageProxy) {
  const fields: PdfField[] = []
  for (const w of await widgets(page)) {
    const f = fieldFor(page, w)
    if (f) fields.push(f)
  }
  return fields
}
function describe(field: PdfField) {
  const { key, label, name, type, values, options, locked, maxLength } = field
  return JSON.stringify({
    key,
    label,
    name: name !== label ? name : undefined,
    type,
    values,
    options: options?.map((o) => [o.value, o.label]),
    locked,
    maxLength,
  })
}

/** The same export IDs and widget keys reach the model and the page editor. */
export function pdfText(bytes: Uint8Array) {
  return open(bytes, async (pdf) => {
    const parts: { text: string; page: number; start: number }[] = []
    const readOnly = await limitation(pdf)
    let size = 0
    let clipped = false
    for (let i = 1; i <= Math.min(pdf.numPages, formPageLimit) && size < 500000; i++) {
      const page = await pdf.getPage(i)
      let text = '\n[第 ' + i + ' 页]\n' + (await textOf(page))
      const fields = await fieldsOn(page)
      if (fields.length)
        text +=
          '\n' +
          (readOnly ?? '表单字段，选项按 [导出值, 显示名称] 排列') +
          '\n' +
          fields.map(describe).join('\n')
      page.cleanup()
      clipped = size + text.length > 500000
      if (clipped) text = text.slice(0, 500000 - size)
      parts.push({ text, page: i, start: size })
      size += text.length
    }
    const notice =
      clipped || parts.length < pdf.numPages
        ? 'PDF 文字摘录已截断。只检查了前 ' +
          parts.length +
          ' 页' +
          (clipped ? '（末页不完整）' : '') +
          '，原件共 ' +
          pdf.numPages +
          ' 页。'
        : undefined
    return { parts, notice }
  })
}
export async function readPdf(bytes: Uint8Array) {
  const { parts, notice } = await pdfText(bytes)
  return parts.map((p) => p.text).join('') + (notice ? '\n[' + notice + ']' : '')
}
export function renderPdfPage(bytes: Uint8Array, index: number): Promise<PdfPage> {
  return open(bytes, async (pdf) => {
    check(
      Number.isSafeInteger(index) && index >= 1 && index <= pdf.numPages,
      'invalid_pdf_page',
      '找不到这一页',
      400,
    )
    const page = await pdf.getPage(index)
    const first = page.getViewport({ scale: 1 })
    const scale = Math.min(1280 / first.width, 1760 / first.height, 4)
    check(
      Number.isFinite(scale) && scale > 0 && Math.min(first.width, first.height) * scale >= 1,
      'invalid_page',
      'PDF 页面尺寸无效',
    )
    const viewport = page.getViewport({ scale })
    const { createCanvas } = await import('@napi-rs/canvas')
    const surface = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    // The interactive widgets use the client's fonts. Rendering them twice
    // would obscure CJK values in documents that only embed a Latin font.
    const fields = await fieldsOn(page)
    check(fields.length <= 500, 'pdf_fields', '这一页的字段过多，请下载原文件查看')
    await page.render({
      viewport,
      canvas: null,
      canvasContext: surface.getContext('2d') as unknown as CanvasRenderingContext2D,
      annotationMode: fields.length ? AnnotationMode.ENABLE_FORMS : AnnotationMode.ENABLE,
    }).promise
    return {
      kind: 'pdf-page',
      page: index,
      total: pdf.numPages,
      width: surface.width,
      height: surface.height,
      image: 'data:image/png;base64,' + surface.toBuffer('image/png').toString('base64'),
      text: (await textOf(page)).slice(0, 120000),
      fields,
      readOnly: await limitation(pdf),
    }
  })
}

type RecordValue = { identity: string; values: string[] }
async function inspect(pdf: PDFDocumentProxy, changes: Map<string, string[]>) {
  const records = new Map<string, RecordValue>()
  let changed = 0
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i)
    for (const w of await widgets(page)) {
      const key = keyFor(page, w)
      check(!records.has(key) && records.size < 1000, 'bad_fields', 'PDF 字段重复或过多')
      const identity = JSON.stringify([
        w.fieldType,
        w.fieldName,
        w.rect,
        w.options,
        w.readOnly,
        w.exportValue,
        w.buttonValue,
      ])
      const entry = { identity, values: valuesOf(w) }
      records.set(key, entry)
      const request = changes.get(key)
      if (!request) continue
      const field = fieldFor(page, w)
      check(field, 'invalid_field', '无法填写隐藏或不支持的字段')
      const values = normalize(field, request)
      if (sameValues(entry.values, values)) continue
      entry.values = values
      const value =
        field.type === 'checkbox' ? values[0] !== 'Off' : field.type === 'multi' ? values : values[0]
      pdf.annotationStorage.setValue(w.id, { value })
      changed++
    }
    page.cleanup()
  }
  return { changed, records }
}

export function fillPdf(bytes: Uint8Array, edits: PdfChange[]) {
  return open(bytes, async (pdf) => {
    const reason = await limitation(pdf)
    check(!reason, 'pdf_read_only', reason || '请用专用阅读器填写这份 PDF')
    const changes = new Map(edits.map((e) => [e.key, e.values]))
    check(
      changes.size === edits.length && edits.length <= 100,
      'duplicate_field',
      '每个字段只可指定一次，一次最多修改 100 个字段',
    )
    const { records, changed } = await inspect(pdf, changes)
    for (const key of changes.keys())
      check(records.has(key), 'invalid_field', '找不到目标字段，请重新读取当前版本')
    check(changed, 'pdf_unchanged', '未更改任何字段')
    const file = await pdf.saveDocument()
    await open(file, async (after) => {
      const failure = '保存后字段与预期不符，原件未修改。请使用专用阅读器。'
      check(after.numPages === pdf.numPages, 'invalid_pdf_result', failure)
      const next = await inspect(after, new Map())
      check(next.records.size === records.size, 'invalid_pdf_result', failure)
      for (const [key, expected] of records) {
        const actual = next.records.get(key)
        check(
          actual?.identity === expected.identity && sameValues(actual.values, expected.values),
          'invalid_pdf_result',
          failure,
        )
      }
    })
    return { kind: 'pdf-filled' as const, file, changed }
  })
}
