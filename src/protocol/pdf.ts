export type PdfOption = { label: string; value: string }
export type PdfField = {
  // Page and PDF object reference. A display name need not be unique.
  key: string
  name: string
  label: string
  type: 'text' | 'multiline' | 'checkbox' | 'choice' | 'list' | 'multi' | 'radio'
  values: string[]
  options?: PdfOption[]
  required?: boolean
  locked?: boolean
  maxLength?: number
  // Percent of the rotated page, top-left origin.
  box: [number, number, number, number]
}
export type PdfPage = {
  kind: 'pdf-page'
  page: number
  total: number
  image: string
  width: number
  height: number
  text: string
  fields: PdfField[]
  readOnly?: string
}
export type PdfChange = { key: string; values: string[] }
export function displayValue(field: PdfField, values = field.values) {
  if (field.type === 'checkbox') return values[0] === 'Off' ? '未勾选' : '已勾选'
  return values.map((v) => field.options?.find((o) => o.value === v)?.label ?? v).join('、')
}
export function sameValues(a: string[], b: string[]) {
  return a.length === b.length && a.every((x, i) => x === b[i])
}
