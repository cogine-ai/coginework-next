import type { Turn } from '../../protocol/views.ts'
import { fileReferences } from '../files/mentions.ts'

const general = new Set([
  'more_tools',
  'ask_user',
  'read_material',
  'workspace_files',
  'search_workspace',
  'write_document',
  'plan_once',
  'plan_recurring',
])

// Reduce the first request only. Keep Pi's full declared capability set so
// an in-flight correction or a valid direct call can use it immediately.
// One discovery call restores the normal surface, including any new tools.
export function compactTools(turn: Turn, tools: unknown) {
  // The destination format is known. Retain the same small set during
  // read, selection and verification. Errors or discovery reopen the rest.
  if (
    Array.isArray(tools) &&
    turn.expected?.length === 1 &&
    /\.[ct]sv$/i.test(turn.expected[0]!.name) &&
    !turn.originals &&
    !turn.prerequisite &&
    !turn.revision &&
    !turn.synthesis &&
    !turn.method &&
    !turn.skill &&
    !turn.requests.length &&
    !turn.answerRepair &&
    !turn.goal &&
    !turn.reviewScope &&
    tools.some((t) => t?.function?.name === 'select_rows') &&
    tools.some((t) => t?.function?.name === 'more_tools') &&
    turn.steps.every((s) => s.status === 'done' && ['read_material', 'select_rows'].includes(s.name))
  ) {
    const hide = new Set([
      'ask_user',
      'workspace_files',
      'search_workspace',
      'calculate',
      'summarize_table',
      'analyze_table',
      'write_document',
    ])
    return tools.filter((t) => !hide.has(t?.function?.name))
  }
  if (
    turn.text.length > 320 ||
    turn.steps.length ||
    turn.revision ||
    turn.attempt > 1 ||
    turn.files.length ||
    turn.method ||
    turn.skill ||
    turn.expected?.length ||
    turn.originals ||
    turn.reversal ||
    turn.required ||
    turn.continueFrom ||
    turn.goal ||
    turn.methodTrial ||
    turn.schedule ||
    turn.requests.length ||
    turn.review ||
    turn.prerequisite ||
    turn.answerRepair ||
    turn.synthesis ||
    turn.windowLabel ||
    turn.locations?.length ||
    !Array.isArray(tools)
  )
    return
  const names = tools.map((t) => t?.function?.name)
  if (!names.includes('more_tools') || !names.every((n) => general.has(n))) return
  // A specific material, effect or hand-off is a good reason to offer the
  // real schema immediately. No decision about how to answer is made here.
  if (
    fileReferences(turn.text).length ||
    /(?:附件|路径|文件|目录|仓库|网页|搜索|查找|查询|查阅|工作区|工作台|材料|联网|资料|文档|源码|保存|生成|导出|提醒我|定时|按时|每周|每天|每隔|分钟后|先问|请问我|\b(?:file|folder|directory|search|workspace|web|document|schedule|remind me|ask me|save|generate|create)\b)/iu.test(
      turn.text,
    )
  )
    return
  return tools.filter((t) => t.function.name === 'more_tools')
}
