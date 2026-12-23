import type { Artifact, Edition, Turn, VerifiedFile } from './views.ts'
export const targets = [
  'file',
  'workbook',
  'document',
  'word',
  'presentation',
  'pdf',
  'design',
  'cut',
] as const
export type Target = (typeof targets)[number]
export const deliverables: Record<Target, { label: string; hint: string }> = {
  file: { label: '可下载文件', hint: '用工作台的交付工具创建文件。' },
  workbook: {
    label: '可复算工作簿',
    hint: '订单净额用 summarize_table，其他表格分组统计用 analyze_table。须交付带公式的 XLSX。',
  },
  document: { label: '可编辑文档', hint: '用 write_document 写出可编辑的原件。' },
  word: {
    label: 'Word 文档',
    hint: '用 write_document 写出 .docx 文件，正文使用 Markdown 标题、列表或表格。',
  },
  presentation: {
    label: 'PowerPoint 演示',
    hint: '用 write_document 写出 .pptx 文件，以一级标题作封面，二级标题分节。',
  },
  pdf: {
    label: '已填写的 PDF',
    hint: '先 read_material 找到 PDF 字段与选项，再用 fill_pdf 填写字段并交付 PDF 副本。',
  },
  design: { label: '分层海报', hint: '用 create_poster 创建可编辑图层。' },
  cut: { label: '短片工程', hint: '用 create_cut 或 replace_clip 生成可继续编辑的工程。' },
}

export function deliveryTarget(turn: Pick<Turn, 'required' | 'rejectedFormat'>) {
  return turn.required ?? turn.rejectedFormat
}

export function matches(kind: Target, artifact: Artifact) {
  return (
    kind === 'file' ||
    kind === artifact.kind ||
    (kind === 'pdf' &&
      artifact.kind === 'file' &&
      artifact.editions.at(-1)?.resource.mime === 'application/pdf' &&
      artifact.derivedFrom?.resource.mime === 'application/pdf') ||
    (kind === 'workbook' && artifact.kind === 'analysis') ||
    (kind === 'word' && artifact.kind === 'office' && /\.docx$/i.test(artifact.name)) ||
    (kind === 'presentation' && artifact.kind === 'office' && /\.pptx$/i.test(artifact.name)) ||
    (kind === 'document' &&
      (artifact.kind === 'markdown' ||
        artifact.kind === 'text' ||
        (artifact.kind === 'office' && /\.docx$/i.test(artifact.name))))
  )
}
// Old workspaces predate edition-specific attempts and revisions. Never let
// missing metadata satisfy an explicit check on a newer attempt.
export function editionOf(e: Edition, t: Turn) {
  return e.turnId === t.id && (e.attempt ?? 1) === t.attempt && (e.revision ?? 0) === t.revision
}

// A preparation is always visible as a draft. It cannot by itself close
// the question or count as a verified output before the reader replies.
export function deliverableEdition(e: Edition, t: Turn) {
  if (!editionOf(e, t)) return false
  if (!e.preparedFor) return true
  const q = t.requests.find((q) => q.id === e.preparedFor)
  return (
    !!q?.answer &&
    !!q.preparation?.history.some((part) =>
      part.drafts?.some(
        (d) => d.name === e.resource.name && d.version === e.version && !!d.artifactId && !d.issue,
      ),
    )
  )
}

/** Resolve receipts without depending on the current order of a task's files. */
export function verifiedFiles(turn: Pick<Turn, 'verified'>): VerifiedFile[] {
  if (!turn.verified) return []
  const { additional, ...primary } = turn.verified
  return additional ? [primary, ...additional] : [primary]
}
