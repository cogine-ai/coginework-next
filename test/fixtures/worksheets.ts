import { unzipSync, zipSync, strFromU8 as decode, strToU8 as encode } from 'fflate'
import { workbook, summarize } from '../../src/host/files/tables.ts'

export function worksheets() {
  const bytes = workbook(
    summarize([
      ['类别', '金额', '退款', '地区'],
      ['日用', '100', '0', '华北'],
    ]),
    '原始',
  )
  const files = unzipSync(bytes)
  const replace = (path: string, needle: string, value: string) => {
    files[path] = encode(decode(files[path]!).replace(needle, value))
  }
  replace(
    'xl/workbook.xml',
    '<sheets>',
    '<sheets><sheet name="隐藏" state="hidden" sheetId="9" r:id="rId9"/><sheet name="六月 &amp; 上海" sheetId="8" r:id="rId8"/>',
  )
  for (const id of [8, 9]) {
    const file = 'xl/worksheets/sheet' + id + '.xml'
    replace(
      '[Content_Types].xml',
      '</Types>',
      '<Override PartName="/' +
        file +
        '" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    )
    replace(
      'xl/_rels/workbook.xml.rels',
      '</Relationships>',
      '<Relationship Id="rId' +
        id +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/' +
        file +
        '"/></Relationships>',
    )
    files[file] = encode(
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>地区</t></is></c><c r="B1" t="inlineStr"><is><t>金额</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>上海</t></is></c><c r="B2"><v>' +
        (id === 8 ? '735' : '981') +
        '</v></c></row></sheetData></worksheet>',
    )
  }
  return zipSync(files)
}
