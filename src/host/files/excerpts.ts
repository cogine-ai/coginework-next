import type { Store } from '../store.ts'
import type { Resource } from '../../protocol/views.ts'
import type { TablePreview, MatchPage, Worksheet, Reading } from '../../protocol/material.ts'
import { locate, preview } from './documents.ts'
import { textPage, findIn } from './locate.ts'
import { readResource } from './resources.ts'
import { isUtf8 } from 'node:buffer'
import { textDocument, originalLimit } from '../../protocol/text-file.ts'
import { check } from '../errors.ts'

function tabName(tab: Worksheet) {
  if (!tab.sheet) return ''
  const names = tab.sheets?.slice(0, 18).join('、') ?? ''
  return ` · 工作表 ${tab.sheet}${(tab.sheets?.length ?? 0) > 1 ? '（可选 ' + names + ((tab.sheets?.length ?? 0) > 18 ? ' 等' : '') + '）' : ''}`
}
function matches(result: MatchPage, human: boolean) {
  const { count, offset, hits, notice, capped } = result
  const lines = hits.map((h, i) => {
    const at = h.cell
      ? h.cell + '，格内偏移 ' + h.offset
      : (h.page ? '第 ' + h.page + ' 页，' : '') + '字符偏移 ' + h.offset
    return `${i + offset + 1}. ${at}　${h.before}${h.match}${h.after}${h.neighbors ? '\n同一行　' + h.neighbors : ''}`
  })
  const next = offset + hits.length
  if (next < count)
    lines.push(
      human ? '还有匹配，打开原件查找以查看其余结果。' : '保持 query 不变，下一组 offset=' + next,
    )
  else if (!human && !capped) lines.push('已到末尾。匹配总数为 ' + count + '，无需继续调整 offset。')
  if (capped) lines.push('结果超过上限，请缩小查找范围。')
  if (notice) lines.push(notice)
  return tabName(result) + '，' + (capped ? '超过' : '共 ') + count + ' 处匹配\n' + lines.join('\n')
}
function table(content: TablePreview, short: boolean, human: boolean) {
  const { offset, rows, count, clipped } = content
  const budget = short ? 1200 : 14000
  const lines: string[] = []
  let used = 0,
    partial = false
  for (const row of rows) {
    const line = row.join('\t')
    if (used + line.length > budget) {
      // Do not hide a suffix behind a next-page offset that skips unseen rows.
      if (!lines.length) {
        lines.push(textPage(line, 0, budget).text + '…')
        partial = true
      }
      break
    }
    lines.push(line)
    used += line.length + 1
  }
  const next = offset + lines.length
  if (partial || clipped?.length) {
    const cells = clipped?.slice(0, 6).join('、') || ''
    lines.push(
      human
        ? '部分内容较长，请打开原件查看完整单元格。'
        : '部分内容省略' +
            (cells ? '（含 ' + cells + '）' : '') +
            '，可用 cell 按 A1 地址读完整值，或用 query 查找。',
    )
  }
  if (next < count)
    lines.push(
      human ? '还有其他行，请打开原件查看。' : '下一行 offset=' + next + '，也可用 query 直接查找。',
    )
  return {
    text: `${tabName(content)}，共 ${count} 行，起始偏移 ${offset}\n${lines.join('\n')}`,
    range: {
      unit: 'row' as const,
      end: next,
      total: count,
      complete: offset === 0 && next === count && !partial && !clipped?.length,
    },
  }
}

export type ReadOptions = {
  offset?: number
  sheet?: string
  query?: string
  cell?: string
  short?: boolean
  needle?: string
  human?: boolean
  raw?: boolean
}
export async function readExcerpt(
  { db }: { db: Store },
  ref: Resource,
  { offset = 0, sheet, query, cell, short = false, human = false, needle, raw }: ReadOptions = {},
): Promise<{
  text: string
  reading?: Reading
  completeText?: true
  sample?: import('../../protocol/material.ts').RowSample
}> {
  const tabular = /\.(xlsx|csv|tsv)$/i.test(ref.name)
  function literal() {
    check(
      textDocument(ref.name) && ref.size <= originalLimit && !sheet && !cell,
      'bad_raw',
      '原文模式仅支持 512 KB 内的文本，不要指定单元格或工作表。',
    )
    const bytes = readResource(db, ref)
    check(isUtf8(bytes) && !bytes.includes(0), 'bad_text', '请核对原件的编码。需要 UTF-8 文本。')
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '')
    return query !== undefined ? findIn([{ text }], { query, offset }) : textPage(text, offset, 14000)
  }
  const content = raw
    ? literal()
    : query !== undefined || cell !== undefined
      ? await locate(db, ref, { query, cell, sheet, offset })
      : await preview(db, ref, offset, tabular ? (short ? 5 : 80) : short ? 1200 : 14000, sheet, needle)
  const source = [ref.path ?? ref.name, ref.hash.slice(0, 10)].join(' · ')
  if (content.kind === 'matches') {
    const text = source + matches(content, human)
    const first = content.hits[0]
    const range = {
      unit: 'match' as const,
      end: content.offset + content.hits.length,
      total: content.count,
      complete: false,
    }
    if (!first)
      return {
        text,
        reading: { resource: ref, point: { offset: 0, range, query, sheet: content.sheet } },
      }
    return {
      text,
      reading: {
        resource: ref,
        point: {
          range,
          query: first.match,
          ordinal: content.offset,
          count: content.count,
          offset: first.offset,
          ...(content.sheet ? { sheet: content.sheet } : {}),
          ...(first.cell ? { cell: first.cell } : {}),
          ...(first.page ? { page: first.page } : {}),
        },
      },
    }
  }
  if (content.kind === 'table' && content.exact && needle) {
    const { cell, fields } = content.exact
    const reading: Reading = {
      resource: ref,
      point: {
        cell,
        query: needle,
        offset: 0,
        ordinal: 0,
        count: 1,
        ...(content.sheet ? { sheet: content.sheet } : {}),
      },
    }
    const text =
      source +
      tabName(content) +
      '，共 ' +
      content.count +
      ' 行。\n唯一完整匹配在 ' +
      cell +
      '。同一行的原件摘录（首行为列名，… 表示省略）\n' +
      JSON.stringify(fields) +
      '\n仅供核对这条记录，其余按需用 read_material 读取。'
    return { text, sample: { reading, fields } }
  }
  if (content.kind === 'table') {
    const page = table(content, short, human)
    return {
      text: source + page.text,
      reading: {
        resource: ref,
        point: { offset: content.offset, sheet: content.sheet, range: page.range },
      },
    }
  }
  const label =
    content.kind === 'cell'
      ? tabName(content) + ' · ' + content.cell
      : content.confidence !== undefined
        ? ' · 本机识别文字，重要数字请对照原图'
        : ''
  const next = content.offset + content.text.length
  const notice = content.kind === 'text' && content.notice ? '\n' + content.notice : ''
  const continuation =
    next < content.count
      ? human
        ? '\n还有内容，请打开原件查看。'
        : '\n' +
          (content.kind === 'cell' ? '保持 cell 不变，' : '也可用 query 直接查找，') +
          '续读 offset=' +
          next
      : ''
  const text = `${source}${label}，共 ${content.count} 个字符，起始偏移 ${content.offset}\n${content.text}${continuation}${notice}`
  if (content.kind === 'cell')
    return {
      text,
      reading: {
        resource: ref,
        point: {
          range: {
            unit: 'cell',
            end: next,
            total: content.count,
            complete: content.offset === 0 && next === content.count,
          },
          cell: content.cell,
          offset: content.offset,
          ...(content.sheet ? { sheet: content.sheet } : {}),
        },
      },
    }
  return {
    text,
    reading: {
      resource: ref,
      point: {
        offset: content.offset,
        range: {
          unit: 'text',
          end: next,
          total: content.count,
          complete: !content.offset && next === content.count && !notice,
        },
      },
    },
    ...(short &&
    content.offset === 0 &&
    next === content.count &&
    !notice &&
    ref.mime.startsWith('text/')
      ? { completeText: true as const }
      : {}),
  }
}
export async function excerpt(host: { db: Store }, ref: Resource, options?: ReadOptions) {
  return (await readExcerpt(host, ref, options)).text
}
