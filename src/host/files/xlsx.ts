import { strToU8, zipSync } from 'fflate'
export const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pack = 'http://schemas.openxmlformats.org/package/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.'
const xml = (s: string) => strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + s)
const esc = (s: string) =>
  s
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .slice(0, 32000)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
export const cell = (address: string, value: number | string, style = 0, formula = '') =>
  '<c r="' +
  address +
  '" s="' +
  style +
  '" ' +
  (typeof value === 'string'
    ? 't="inlineStr"><is><t>' + esc(value) + '</t></is>'
    : '>' + (formula ? '<f>' + esc(formula) + '</f>' : '') + '<v>' + value + '</v>') +
  '</c>'
export const line = (n: number, body: string, height = 23) =>
  '<row r="' + n + '" ht="' + height + '" customHeight="1">' + body + '</row>'
const font = (size: number, color: string, bold = false) =>
  '<font>' +
  (bold ? '<b/>' : '') +
  '<sz val="' +
  size +
  '"/><color rgb="FF' +
  color +
  '"/><name val="Calibri"/></font>'
const fill = (rgb: string) =>
  '<fill><patternFill patternType="solid"><fgColor rgb="FF' +
  rgb +
  '"/><bgColor indexed="64"/></patternFill></fill>'
const style = (f: number, bg: number, num = 0) =>
  '<xf numFmtId="' +
  num +
  '" fontId="' +
  f +
  '" fillId="' +
  bg +
  '" borderId="0" xfId="0" applyAlignment="1" applyFont="1" applyFill="1" applyNumberFormat="1"><alignment vertical="center" indent="1"/></xf>'
const styles =
  '<styleSheet xmlns="' +
  main +
  '"><fonts count="4">' +
  font(11, '203142') +
  font(16, 'FFFFFF', true) +
  font(11, 'FFFFFF', true) +
  font(11, '13665C', true) +
  '</fonts><fills count="5"><fill><patternFill patternType="none"/></fill>' +
  '<fill><patternFill patternType="gray125"/></fill>' +
  fill('193044') +
  fill('17786D') +
  fill('E6F6F2') +
  '</fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="7">' +
  style(0, 0) +
  style(1, 2) +
  style(2, 3) +
  style(0, 0, 4) +
  style(3, 4, 4) +
  style(3, 4) +
  style(0, 4) +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'

// Titles are fixed by the application. Only typed numbers and generated references
// may become formulas, user-provided labels always go through inline strings.
type Page = { name: 'Orders' | '汇总' | 'Summary' | 'Data'; body: string }
export function packBook(sheets: Page[]) {
  const pages: Record<string, Uint8Array> = {}
  let workbook = '',
    types = '',
    parts = ''
  sheets.forEach(({ name, body }, i) => {
    const n = i + 1,
      file = 'worksheets/sheet' + n + '.xml'
    workbook += `<sheet name="${name}" sheetId="${n}" r:id="rId${n}"/>`
    types += `<Override PartName="/xl/${file}" ContentType="${mime}worksheet+xml"/>`
    parts += `<Relationship Id="rId${n}" Type="${rel}/worksheet" Target="${file}"/>`
    pages['xl/' + file] = xml(body)
  })
  const entries = {
    '[Content_Types].xml': xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}sheet.main+xml"/>${types}<Override PartName="/xl/styles.xml" ContentType="${mime}styles+xml"/></Types>`,
    ),
    '_rels/.rels': xml(
      `<Relationships xmlns="${pack}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ),
    'xl/workbook.xml': xml(
      `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>${workbook}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': xml(
      `<Relationships xmlns="${pack}">${parts}<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    ),
    'xl/styles.xml': xml(styles),
    ...pages,
  }
  return zipSync(entries, { level: 6, mtime: new Date(2026, 0, 1) })
}
