import { AnnotationType, type PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PdfField, PdfOption } from '../../protocol/pdf.ts'
import { check } from '../errors.ts'

// PDF.js declares getAnnotations() as any[]. Keep that boundary here. Never
// use the user-visible name as a key: it may occur twice on the same page.
type Widget = {
  annotationType: number
  annotationFlags: number
  fieldType?: string
  fieldName?: string
  alternativeText?: string
  fieldValue?: unknown
  id: string
  rect: number[]
  hidden?: boolean
  readOnly?: boolean
  required?: boolean
  password?: boolean
  multiLine?: boolean
  maxLen?: number
  checkBox?: boolean
  radioButton?: boolean
  exportValue?: string
  buttonValue?: string
  multiSelect?: boolean
  combo?: boolean
  options?: { exportValue: string; displayValue: string }[]
}
const listed = (v: unknown) => (Array.isArray(v) ? v.map(String) : v == null ? [] : [String(v)])
const hiddenFlags = 1 | 2 | 32 // Invisible, Hidden, NoView
export function keyFor(page: PDFPageProxy, w: Widget) {
  return page.pageNumber + '.' + w.id
}

export async function widgets(page: PDFPageProxy) {
  const entries: Widget[] = await page.getAnnotations({ intent: 'any' })
  return entries.filter((w) => w.annotationType === AnnotationType.WIDGET)
}

export function valuesOf(w: Widget) {
  const values = listed(w.fieldValue)
  if (w.checkBox) return [values[0] ?? 'Off']
  if (w.fieldType === 'Tx') return [values[0] ?? '']
  return values
}
function options(w: Widget): PdfOption[] | undefined {
  if (w.checkBox)
    return [
      { value: 'Off', label: '未勾选' },
      { value: w.exportValue || 'Yes', label: '已勾选' },
    ]
  if (w.radioButton) return [{ value: w.buttonValue ?? '', label: w.buttonValue ?? '' }]
  return w.options?.map(({ exportValue, displayValue }) => ({
    value: exportValue,
    label: displayValue || exportValue,
  }))
}

export function fieldFor(page: PDFPageProxy, w: Widget): PdfField | undefined {
  if (w.password || w.hidden || w.annotationFlags & hiddenFlags) return
  const type =
    w.fieldType === 'Tx'
      ? w.multiLine
        ? 'multiline'
        : 'text'
      : w.fieldType === 'Ch'
        ? w.multiSelect
          ? 'multi'
          : w.combo
            ? 'choice'
            : 'list'
        : w.checkBox
          ? 'checkbox'
          : w.radioButton
            ? 'radio'
            : undefined
  if (!type || !w.id) return
  const viewport = page.getViewport({ scale: 1 })
  const [x, y] = viewport.convertToViewportPoint(w.rect[0]!, w.rect[1]!)
  const [u, v] = viewport.convertToViewportPoint(w.rect[2]!, w.rect[3]!)
  const box: [number, number, number, number] = [
    (Math.min(x!, u!) * 100) / viewport.width,
    (Math.min(y!, v!) * 100) / viewport.height,
    (Math.abs(u! - x!) * 100) / viewport.width,
    (Math.abs(v! - y!) * 100) / viewport.height,
  ]
  if (!box.every(Number.isFinite) || !box[2] || !box[3]) return
  const name = w.fieldName || w.id
  const label = w.alternativeText || name
  const choices = options(w)
  const ambiguous =
    choices && (choices.length > 300 || new Set(choices.map((o) => o.value)).size !== choices.length)
  return {
    key: keyFor(page, w),
    name,
    label,
    type,
    values: valuesOf(w),
    box,
    options: choices?.length && choices.length <= 300 ? choices : undefined,
    required: w.required || undefined,
    locked:
      w.readOnly ||
      ambiguous ||
      type === 'radio' ||
      (w.fieldType === 'Ch' && !choices?.length) ||
      (!w.exportValue && w.checkBox) ||
      undefined,
    maxLength: w.maxLen && w.maxLen > 0 ? w.maxLen : undefined,
  }
}

export function normalize(field: PdfField, values: string[]) {
  check(!field.locked, 'locked_field', '字段不可编辑或需要专用的 PDF 阅读器')
  if (field.type === 'text' || field.type === 'multiline') {
    check(
      values.length === 1 &&
        !values[0]!.includes('\u0000') &&
        (field.type === 'multiline' || !/[\r\n]/.test(values[0]!)) &&
        (!field.maxLength || [...values[0]!].length <= field.maxLength),
      'invalid_pdf_text',
      '字段长度超限或内容格式不符',
    )
    return values
  }
  const selection = new Set(values)
  const ordered = (field.options ?? []).filter((o) => selection.has(o.value)).map((o) => o.value)
  check(
    (field.type === 'multi' ? values.length > 0 : values.length === 1) &&
      ordered.length === values.length,
    'invalid_pdf_value',
    '请选择字段中列出的选项，并使用对应的导出值',
  )
  return ordered
}
