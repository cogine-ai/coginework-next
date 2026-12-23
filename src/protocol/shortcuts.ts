import type { Method, Turn } from './views.ts'

export const shortcuts = ['表格', '笔记', '海报', '剪辑', '阅读', '提醒'] as const
export type Shortcut = (typeof shortcuts)[number]
// Method records keep their original IDs. Both spellings work on every device.
export const englishCommands: Record<Shortcut, string> = {
  表格: 'report',
  笔记: 'note',
  海报: 'poster',
  剪辑: 'cut',
  阅读: 'read',
  提醒: 'remind',
}
export const templates: Record<Shortcut, { name: string; hint: string; instructions: string }> = {
  表格: {
    name: '订单净额汇总',
    hint: '填写本次地区，也可留空汇总全部。请添加一份表格。',
    instructions:
      '使用这次提供的订单表。识别地区、类别、金额和退款列。只在用户本次指定地区时筛选。逐行扣除退款，按类别和总计复核，交付保留计算公式的 Excel 原件。',
  },
  笔记: {
    name: '整理成文档',
    hint: '第一行写标题，下一行开始写正文。',
    instructions: '用本次提供的标题和正文整理成可编辑的 Markdown 文档，保留原文里的日期、金额和人名。',
  },
  海报: {
    name: '制作活动海报',
    hint: '第一行写主标题，第二行写副标题。',
    instructions: '从本次材料提取主标题和副标题，制作可编辑海报。保留独立图层，检查文字完整。',
  },
  剪辑: {
    name: '制作短片',
    hint: '按顺序添加视频或照片，第一行写标题，之后每行一段字幕。',
    instructions: '按附件顺序创建短片工程，逐段保留手工字幕、素材和时长。',
  },
  阅读: {
    name: '查阅材料',
    hint: '附加文件。留空查看摘录，填写关键词查找原文。',
    instructions: '查阅本次附加的材料并标明来源。列出关键原文，不要猜测缺失信息。',
  },
  提醒: {
    name: '发送提醒',
    hint: '写下这次要提醒的事。',
    instructions: '简短提醒本次指定事项，保留日期和具体的人与事。',
  },
}
export function shortcutOf(text: string) {
  const first = text.trim().split(/\s/)[0]
  return shortcuts.find((s) => '/' + s === first || '/' + englishCommands[s] === first)
}
// A file or receipt belongs to the originating command, even when another
// device with a different interface language subsequently opens that task.
export function englishCommand(turn: Pick<Turn, 'model' | 'text'> | undefined, key: Shortcut) {
  return (
    turn?.model === 'workbench' &&
    turn.text.trimStart().split(/\s/, 1)[0] === '/' + englishCommands[key]
  )
}
export function localInput(text: string, method?: Method) {
  if (!method?.shortcut || shortcutOf(text) === method.shortcut) return text.trim()
  return ('/' + method.shortcut + ' ' + text.trim()).trim()
}
export function autoTitle(input: string, fallback: string) {
  const shortcut = shortcutOf(input)
  const text = input.trim()
  const content = shortcut
    ? (text
        .replace(/^\/\S+/, '')
        .trim()
        .split(/\r?\n/)[0] ?? '')
    : text
  const english = shortcut && text.startsWith('/' + englishCommands[shortcut])
  const name =
    shortcut === '表格'
      ? english
        ? (content ? content + ' ' : '') + 'order summary'
        : content + '订单汇总'
      : shortcut === '阅读'
        ? fallback
        : content
  return Array.from(
    (name || fallback || (english ? 'Untitled task' : '未命名任务')).replace(/\s+/g, ' '),
  )
    .slice(0, 40)
    .join('')
}

/** Explicit local commands and our two portable project formats are handled without a provider. */
export function usesLocalTool(text: string, files: { name: string }[]) {
  return (
    !!shortcutOf(text) ||
    /^\/导出短片(?:\s|$)/.test(text.trim()) ||
    (!text.trim() && files.length === 1 && /\.(?:cw\.(?:json|zip)|cwcut\.zip)$/i.test(files[0]!.name))
  )
}
