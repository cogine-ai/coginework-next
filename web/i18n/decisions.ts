import { englishDecisionTitle } from '../../src/protocol/decisions.ts'
import type { Request } from '../../src/protocol/views.ts'
import { language, translation } from './language.ts'

// Model questions, suggestions and user replies are content, even if they
// exactly match a built-in label. Translations never go back to the host.
const choices = new Map([
  ['允许一次', 'Allow once'],
  ['拒绝', 'Decline'],
  ['取消运行', 'Cancel run'],
  ['选择并继续', 'Select and continue'],
  ['另存为独立方法', 'Save as a separate method'],
  ['保留当前稿', 'Keep current draft'],
  ['另存建议副本', 'Save suggestion as a copy'],
])

export function decisionOption(q: Request, value: string) {
  if (language() !== 'en' || !q.options.includes(value)) return value
  if (q.kind === 'question' && !q.translations && !q.methodSelection && !q.originalSelection)
    return value
  return choices.get(value) ?? value
}

export function decisionTitle(q: Request) {
  return language() === 'en' ? (englishDecisionTitle(q) ?? q.title) : q.title
}

export function decisionDetail(q: Request) {
  if (language() !== 'en') return q.detail
  if (q.originalSelection)
    return 'I’ll read the latest file and prepare a draft. You can review the changes before applying them.'
  return translation(q)?.detail ?? q.detail
}
