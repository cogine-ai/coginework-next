import type { Language } from '../../protocol/language.ts'
import { packBook, cell, line, main } from './xlsx.ts'
import { parseCents, amountLimit } from '../../protocol/money.ts'
import { parse } from 'csv-parse/sync'
import { unzipSync, strFromU8 } from 'fflate'
import { XMLParser } from 'fast-xml-parser'
import { check, WorkError } from '../errors.ts'
import { extname } from 'node:path'

const rowLimit = 20000
const colLimit = 180
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
  processEntities: false,
})
function array<T>(v: T | T[] | undefined): T[] {
  return v === undefined ? [] : Array.isArray(v) ? v : [v]
}
function unescapeXml(text: unknown) {
  return String(text ?? '').replace(
    /&(quot|apos|lt|gt|amp);/g,
    (_m, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name] ?? '',
  )
}
type CellText = { t?: string; r?: { t: string } | { t: string }[] }
function inline(cell?: CellText) {
  if (!cell) return ''
  return unescapeXml(
    cell.t ??
      array(cell.r)
        .map((r) => r.t)
        .join(''),
  )
}
type Cell = { '@_r'?: string; '@_t'?: string; is?: CellText; v?: string }
type Row = { '@_r'?: string; c?: Cell[] | Cell }
export function officeParts(data: Uint8Array, select: (name: string) => boolean) {
  let size = 0,
    count = 0
  const files = unzipSync(data, {
    filter: (entry) => {
      if (!select(entry.name)) return false
      size += entry.originalSize
      check(size <= 16000000 && ++count <= 120, 'too_large', '压缩文档展开后过大，请拆分后再试', 413)
      return true
    },
  })
  return Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => {
      const xml = strFromU8(bytes)
      check(!/<!DOCTYPE|<!ENTITY/i.test(xml), 'bad_xml', '文档包含不支持的声明', 422)
      return [name, xml]
    }),
  )
}
type Tab = { '@_name': string; '@_id': string; '@_state'?: string }
type Rel = { '@_Id': string; '@_Type': string; '@_Target': string; '@_TargetMode'?: string }

export type TableData = { rows: string[][]; sheet?: string; sheets?: string[] }

// Tab order is defined by the workbook, not by the file numbers in the ZIP.
// Resolve only internal worksheet targets. Do not substitute a similarly named tab.
export function workbookData(data: Uint8Array, pick?: string): TableData {
  const index = 'xl/workbook.xml',
    links = 'xl/_rels/workbook.xml.rels'
  const meta = officeParts(data, (s) => s === index || s === links)
  check(meta[index] && meta[links], 'no_sheet', '缺少工作表目录，请重新导出 XLSX', 422)
  const rels = new Map<string, string>()
  for (const r of array<Rel>(xmlParser.parse(meta[links]).Relationships?.Relationship)) {
    if (!r['@_Type']?.endsWith('/worksheet') || r['@_TargetMode'] === 'External') continue
    const path = r['@_Target']?.replace(/^\/xl\//, '').replace(/^\.\//, '')
    if (path && /^worksheets\/[^/\\]+\.xml$/.test(path)) rels.set(r['@_Id'], 'xl/' + path)
  }
  const tabs = array<Tab>(xmlParser.parse(meta[index]).workbook?.sheets?.sheet).filter(
    (t) => (!t['@_state'] || t['@_state'] === 'visible') && rels.has(t['@_id']),
  )
  const sheets = tabs.map((t) => unescapeXml(t['@_name']))
  check(
    sheets.length &&
      sheets.length <= 300 &&
      sheets.every((name) => name && name.length <= 100) &&
      new Set(sheets).size === sheets.length,
    'no_sheet',
    '未找到可用的工作表，或工作表名称重复、数量过多',
    422,
  )
  const position = pick === undefined ? 0 : sheets.indexOf(pick)
  const tab = tabs[position]
  check(tab, 'no_sheet', '未找到此工作表，可选 ' + sheets.slice(0, 15).join('、'), 422)
  const member = rels.get(tab['@_id'])!
  const files = officeParts(data, (s) => s === 'xl/sharedStrings.xml' || s === member)
  const source = files[member]
  check(source, 'no_sheet', '无法读取工作表 ' + sheets[position], 422)
  const strings = files['xl/sharedStrings.xml']
  const shared = strings ? array<CellText>(xmlParser.parse(strings).sst?.si).map(inline) : []
  const rows = array<Row>(xmlParser.parse(source).worksheet?.sheetData?.row)
  const output: string[][] = []
  for (const row of rows) {
    const index = Number(row['@_r'] ?? output.length + 1) - 1
    check(
      Number.isInteger(index) && index >= output.length && index <= rowLimit + 1000,
      'sparse_sheet',
      '工作表行号异常或超出范围',
      422,
    )
    while (output.length < index) output.push([])
    const values: string[] = []
    for (const c of array(row.c)) {
      const name = c['@_r']?.match(/^[A-Z]+/)?.[0]
      const col = name
        ? [...name].reduce((s, c) => s * 26 + c.charCodeAt(0) - 64, 0) - 1
        : values.length
      check(col < colLimit, 'too_wide', '表格列数过多，请拆分后再试', 422)
      while (values.length < col) values.push('')
      const type = c['@_t']
      values[col] =
        type === 'inlineStr'
          ? inline(c.is)
          : type === 's'
            ? (shared[Number(c.v)] ?? '')
            : unescapeXml(c.v)
    }
    output.push(values)
  }
  return { rows: output, sheet: sheets[position], sheets }
}

export function readWorkbook(data: Uint8Array, sheet?: string): string[][] {
  return workbookData(data, sheet).rows
}

export function parseTable(
  file: string,
  bytes: Uint8Array,
  sheet?: string,
  preserveText = false,
): string[][] {
  if (extname(file).toLowerCase() === '.xlsx') return readWorkbook(bytes, sheet)
  check(sheet === undefined, 'no_sheet', '只有 XLSX 支持选择工作表', 422)
  check(bytes.length <= 5000000, 'too_large', '文本表格请限制在 5 MB 以内', 413)
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    source = new TextDecoder('gb18030', { fatal: true }).decode(bytes)
  }
  let result: string[][]
  try {
    result = parse(source, {
      delimiter: /\.tsv$/i.test(file) ? '\t' : ',',
      skip_empty_lines: true,
      trim: !preserveText,
      bom: true,
      max_record_size: 120000,
      to: rowLimit + 2,
    })
  } catch {
    throw new WorkError('bad_csv', '无法读取表格，请检查列数、引号和分隔符', 422)
  }
  check(
    result.length <= rowLimit + 1 && result.every((row) => row.length <= colLimit),
    'too_large',
    '表格最多 2 万行、180 列',
    413,
  )
  return result
}

const aliases = {
  id: ['order_id', 'id', '订单号', '订单编号', '单号', '编号', '名称'],
  region: ['region', '地区', '区域', '省份', '城市', '大区'],
  category: ['category', '类别', '分类', '品类', '项目', '商品', '产品'],
  gross: [
    'gross_yuan',
    'gross',
    'amount',
    'revenue',
    '金额',
    '收入',
    '原金额',
    '成交金额',
    '销售额',
    '订单金额',
    '订单金额元',
    '销售金额',
  ],
  refund: ['refund_yuan', 'refund', '退款', '退款额', '退货金额', '退款金额', '退款元'],
}
export type Columns = Partial<Record<keyof typeof aliases, string>>
const normalize = (s: string) => s.toLowerCase().replace(/[\s()（）]/g, '')
function cents(raw: string | undefined, line: number) {
  const n = parseCents(raw)
  check(n !== undefined, 'bad_amount', `第 ${line} 行金额无效，请使用最多两位小数`, 422)
  check(Number.isSafeInteger(n) && Math.abs(n) < amountLimit, 'bad_amount', '金额超出可复算范围', 422)
  return n
}

// A zero net order still counts toward both sides of the transaction.
// Aggregate in cents once, then share the same breakdown with XLSX and Pi.
function balance() {
  return { gross: 0, refund: 0, rows: 0 }
}
function add(t: ReturnType<typeof balance>, gross: number, refund: number) {
  t.gross += gross
  t.refund += refund
  t.rows++
  check(
    Number.isSafeInteger(t.gross) &&
      Number.isSafeInteger(t.refund) &&
      Number.isSafeInteger(t.gross - t.refund),
    'amount_overflow',
    '汇总金额超出范围',
    422,
  )
}
function amounts(t: ReturnType<typeof balance>) {
  return { rows: t.rows, gross: t.gross / 100, refund: t.refund / 100, net: (t.gross - t.refund) / 100 }
}

/** Infer only unambiguous named columns. Money stays in integer cents during aggregation. */
export function summarize(data: string[][], region = '', columns: Columns = {}) {
  const [first, ...lines] = data
  check(
    first && lines.length > 0 && lines.length <= rowLimit,
    'empty_table',
    '请选择包含表头和有效数据的表格',
    422,
  )
  const names = first.map(normalize)
  check(new Set(names).size === names.length, 'duplicate_header', '表头有重复列，请指定不同名称', 422)
  function column(role: keyof typeof aliases) {
    const candidates = columns[role] ? [normalize(columns[role]!)] : aliases[role]
    const indices = names.map((name, i) => (candidates.includes(name) ? i : -1)).filter((i) => i !== -1)
    check(
      indices.length <= 1 && (!columns[role] || indices.length === 1),
      'bad_header',
      '无法确定列 ' + role + '，请明确列名',
      422,
    )
    return indices[0]
  }
  const id = column('id'),
    area = column('region'),
    group = column('category'),
    amount = column('gross'),
    refund = column('refund')
  check(
    amount !== undefined && amount !== refund,
    'missing_amount',
    '请提供金额列，或指定金额和退款的列名',
    422,
  )
  check(!region || area !== undefined, 'missing_region', '无法按地区筛选，表格缺少地区列', 422)
  const rows: {
    id: string
    area: string
    category: string
    gross: number
    refund: number
    net: number
  }[] = []
  const totals = new Map<string, ReturnType<typeof balance>>()
  const all = balance()
  for (const [offset, row] of lines.entries()) {
    if (!row.some((cell) => cell.trim())) continue
    const location = area === undefined ? '' : (row[area]?.trim() ?? '')
    if (region && location !== region) continue
    const gross = cents(row[amount], offset + 2),
      back = refund === undefined ? 0 : cents(row[refund], offset + 2)
    const category = group === undefined ? '全部' : row[group]?.trim() || '未分类'
    const net = gross - back
    const groupTotals = totals.get(category) ?? balance()
    add(groupTotals, gross, back)
    totals.set(category, groupTotals)
    add(all, gross, back)
    rows.push({
      id: (id === undefined ? '' : row[id]) || String(offset + 1),
      area: location,
      category,
      gross: gross / 100,
      refund: back / 100,
      net: net / 100,
    })
  }
  check(rows.length, 'empty_selection', '没有符合筛选条件的记录', 422)
  check(totals.size <= 500, 'too_many_groups', '分类超过 500 种，请选择更合适的分组列', 422)
  const groups = [...totals].map(([category, t]) => ({ category, ...amounts(t) }))
  return { region, rows, groups, summary: amounts(all) }
}

// The workbook stays in its creation language on every later edit. Match its
// fixed structure, never a user's interface setting, when reopening it.
const orderTemplates = {
  'zh-CN': {
    title: '订单净额  /  ',
    all: '全部地区',
    source: '资料版本 ',
    hint: '    ·    单位 元    ·    修改原金额或退款后可复算',
    columns: ['单号', '地区', '类别', '原金额', '退款', '净额'],
    summary: ['类别', '净额', '原金额', '退款', '笔数'],
    total: '总计',
    revision: ' · 手动修订',
  },
  en: {
    title: 'Net orders  /  ',
    all: 'All regions',
    source: 'Source ',
    hint: '    ·    CNY    ·    Edit gross or refund to recalculate',
    columns: ['Order ID', 'Region', 'Category', 'Gross', 'Refund', 'Net'],
    summary: ['Category', 'Net', 'Gross', 'Refund', 'Orders'],
    total: 'Total',
    revision: ' · Manually revised',
  },
} as const

export function workbook(
  data: ReturnType<typeof summarize>,
  source: string,
  language: Language = 'zh-CN',
) {
  const labels = orderTemplates[language]
  const last = data.rows.length + 4,
    end = last + 1
  const sums = (col: 'D' | 'E' | 'F', field: 'gross' | 'refund' | 'net') =>
    cell(col + end, data.summary[field], 4, 'SUM(' + col + '5:' + col + last + ')')
  const grid = [
    line(1, cell('A1', labels.title + (data.region || labels.all), 1), 36),
    line(2, cell('A2', labels.source + source + labels.hint, 6)),
    line(4, labels.columns.map((v, i) => cell('ABCDEF'[i] + '4', v, 2)).join('')),
    ...data.rows.map((r, i) => {
      const n = i + 5
      return line(
        n,
        cell('A' + n, r.id) +
          cell('B' + n, r.area) +
          cell('C' + n, r.category) +
          cell('D' + n, r.gross, 3) +
          cell('E' + n, r.refund, 3) +
          cell('F' + n, r.net, 4, 'D' + n + '-E' + n),
      )
    }),
    line(
      end,
      cell('A' + end, labels.total, 5) + sums('D', 'gross') + sums('E', 'refund') + sums('F', 'net'),
    ),
    line(end + 2, labels.summary.map((v, i) => cell('ABCDE'[i] + String(end + 2), v, 2)).join('')),
    ...data.groups.map((g, i) => {
      const n = end + 3 + i
      // Match the exact grouping used by the host. SUMIF treats some labels
      // as equivalent values or patterns, even when written as text cells.
      const match = '1*EXACT(C5:C' + last + ',A' + n + ')'
      const sum = (column: string) => 'SUMPRODUCT(' + column + '5:' + column + last + ',' + match + ')'
      return line(
        n,
        cell('A' + n, g.category) +
          cell('B' + n, g.net, 4, sum('F')) +
          cell('C' + n, g.gross, 3, sum('D')) +
          cell('D' + n, g.refund, 3, sum('E')) +
          cell('E' + n, g.rows, 0, 'SUMPRODUCT(' + match + ')'),
      )
    }),
  ].join('')
  const sheet =
    '<worksheet xmlns="' +
    main +
    '"><sheetViews><sheetView showGridLines="0" workbookViewId="0">' +
    '<pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    '<cols><col min="1" max="6" width="17" customWidth="1"/></cols><sheetData>' +
    grid +
    '</sheetData>' +
    '<mergeCells count="2"><mergeCell ref="A1:F1"/><mergeCell ref="A2:F2"/></mergeCells></worksheet>'
  return packBook([{ name: 'Orders', body: sheet }])
}

// Only regenerates our versioned order report. Generic uploaded spreadsheets
// are never sent down this path: recreating them would lose arbitrary formulas.
export function adjustReport(
  bytes: Uint8Array,
  edit: Pick<
    import('../../protocol/commands.ts').ActionOf<'workbook.adjust'>,
    'row' | 'order' | 'gross' | 'refund'
  >,
) {
  const sheet = readWorkbook(bytes)
  const heading = sheet[0]?.[0]
  const caption = sheet[1]?.[0]
  const language = heading?.startsWith(orderTemplates.en.title) ? 'en' : 'zh-CN'
  const labels = orderTemplates[language]
  const title = heading?.startsWith(labels.title) && heading.slice(labels.title.length)
  const source =
    caption?.startsWith(labels.source) &&
    caption.endsWith(labels.hint) &&
    caption.slice(labels.source.length, -labels.hint.length)
  const end = sheet.findIndex(
    (r, i) => i >= 4 && r.length === 6 && r[0] === labels.total && !r[1] && !r[2],
  )
  check(
    title && source && sheet[3]?.join('|') === labels.columns.join('|') && end > 4,
    'wrong_template',
    '只支持修改工作台生成的订单净额工作簿。',
    422,
  )
  const row = sheet[edit.row - 1]
  check(
    row?.length === 6 && edit.row >= 5 && edit.row <= end && row[0] === edit.order,
    'wrong_cell',
    '这条订单与原件不符，请重新选择。',
  )
  const previous = { gross: cents(row[3], edit.row) / 100, refund: cents(row[4], edit.row) / 100 }
  const next = { gross: cents(edit.gross, edit.row) / 100, refund: cents(edit.refund, edit.row) / 100 }
  check(previous.gross !== next.gross || previous.refund !== next.refund, 'no_change', '金额未变化')
  row[3] = String(next.gross)
  row[4] = String(next.refund)
  // This is our validated template. Never infer columns from localized captions:
  // losing the ID column would silently replace order IDs with row numbers.
  const [id, region, category, gross, refund] = labels.columns
  const data = summarize(sheet.slice(3, end), title === labels.all ? '' : title, {
    id,
    region,
    category,
    gross,
    refund,
  })
  check(data.rows.length === end - 4, 'unexpected_rows', '订单行数发生变化，请检查原件。')
  const file = workbook(
    data,
    source.endsWith(labels.revision) ? source : source + labels.revision,
    language,
  )
  return {
    kind: 'adjusted' as const,
    file,
    adjustment: { row: edit.row, order: edit.order, previous, next, total: data.summary.net },
  }
}
