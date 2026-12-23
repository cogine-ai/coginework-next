import { textDocument } from '../../protocol/text-file.ts'
import { isUtf8 } from 'node:buffer'
import { parse } from 'csv-parse/sync'
import { unzipSync } from 'fflate'
import { check, WorkError } from '../errors.ts'

// Check the container before a program can publish any of its outputs.
// Content-specific correctness belongs to the task, not file extension checks.
export function checkOutputContent(name: string, bytes: Buffer) {
  const fail = (why: string): never => {
    throw new WorkError('invalid_content', '「' + name + '」' + why + '，文件未交付。', 422)
  }
  if (/\.(?:xlsx|pptx|docx)$/i.test(name)) {
    const part = /\.xlsx$/i.test(name)
      ? 'xl/workbook.xml'
      : /\.docx$/i.test(name)
        ? 'word/document.xml'
        : 'ppt/presentation.xml'
    const missing = new Set(['[Content_Types].xml', part])
    try {
      // Inspect the central directory without expanding a potentially large document.
      unzipSync(bytes, {
        filter: (entry) => {
          if (entry.originalSize) missing.delete(entry.name)
          return false
        },
      })
    } catch {
      fail('不是可读的 Office 文件')
    }
    if (missing.size) fail('缺少 Office 文档的必要内容')
    return
  }
  if (/\.pdf$/i.test(name)) {
    if (!bytes.subarray(0, 1024).includes('%PDF-') || !bytes.subarray(-2048).includes('%%EOF'))
      fail('没有完整的 PDF 文件头和结束标记')
    return
  }
  if (!textDocument(name)) return
  check(isUtf8(bytes) && !bytes.includes(0), 'invalid_content', '「' + name + '」请使用 UTF-8 文本。')
  const body = bytes.toString('utf8').replace(/^\uFEFF/, '')
  if (!body.trim()) fail('只有空白字符')
  if (/\.(?:jsonl?|geojson)$/i.test(name)) {
    try {
      if (/\.jsonl$/i.test(name)) {
        for (const line of body.split(/\r?\n/)) if (line.trim()) JSON.parse(line)
      } else JSON.parse(body)
    } catch {
      fail('无法解析为 JSON')
    }
  }
  if (/\.(?:csv|tsv)$/i.test(name)) {
    try {
      parse(body, {
        delimiter: /\.tsv$/i.test(name) ? '\t' : ',',
        skip_empty_lines: true,
        trim: true,
        on_record: () => null,
      })
    } catch {
      fail('表格的列数或引号不匹配')
    }
  }
}
