import { z } from '../../protocol/schema.ts'
import { watch, type Watch } from '../../protocol/watch.ts'
import type { Turn } from '../../protocol/views.ts'
import { check } from '../errors.ts'

// The manual editor already asks a person which fields should trigger repeats.
// A tool call must distinguish that instruction from fields to ignore. Never
// let a model's column list or the contents of an attachment provide consent.
const proposed = watch.omit({ fields: true }).extend({
  alsoOnChange: z
    .strictObject({
      columns: z.array(z.string().trim().min(1).max(160)).min(1).max(8),
      quote: z.string().trim().min(1).max(360),
    })
    .optional(),
})
const onlyNew = '默认仅新满足时触发。只关心进入条件、或要求忽略某列时，省略 alsoOnChange 和 fields。'
const exclude =
  /(?:不用|无需|不要|不必|不需|不再|不[应会要触提通发]|别|忽略|排除|无关|除非|仅当|只在|仅在|只有|\b(?:no|never|not|ignore|skip|except|only|without|exclude|don['’]t|doesn['’]t|shouldn['’]t)\b)/iu
const repeat =
  /(?:也|仍|再次|另[外加]|再[次发提通]|都[要需]|每次|每当|一律|\b(?:also|too|again|every|whenever|as well|even if)\b)/iu
function quotesExtra(text: string, quote: string, fields: string[]) {
  // Column names are data. A name such as “组别” does not negate a request.
  const withoutNames = (s: string) => fields.reduce((s, c) => s.replaceAll(c, '■'), s)
  const start = text.indexOf(quote)
  if (start < 0 || !repeat.test(withoutNames(quote))) return false
  // Include the surrounding clause so quoting just the end of a negative
  // request cannot turn it into an affirmative one.
  const boundary = /[，,。.!！?？;；\n]/u
  const clause =
    text.slice(0, start).split(boundary).at(-1)! +
    quote +
    text.slice(start + quote.length).split(boundary)[0]
  return !exclude.test(withoutNames(clause))
}
export function proposedWatch(
  value: unknown,
  turn: Pick<Turn, 'text' | 'correction'>,
): {
  rule: Watch
  quote?: string
} {
  const parsed = proposed.safeParse(value)
  check(parsed.success, 'bad_watch', '请核对编号列和条件。' + onlyNew)
  const { alsoOnChange: extra, ...rule } = parsed.data
  if (!extra) return { rule }
  check(
    rule.event !== 'leave' &&
      extra.columns.every((c) => extra.quote.includes(c)) &&
      quotesExtra(turn.correction?.text || turn.text, extra.quote, extra.columns),
    'missing_repeat_instruction',
    onlyNew + '需要额外触发时，请逐字引用用户明确要求这些列变化也要触发的原句，或先问清楚。',
  )
  return { rule: { ...rule, fields: extra.columns }, quote: extra.quote }
}

// A reminder is displayed directly. Remove a narrator's wrapper before
// showing the proposal, unless the user supplied those exact words.
export function reminderBody(raw: string, turn: Pick<Turn, 'text' | 'correction'>, rule?: Watch) {
  const body = raw.trim().replace(/^\/提醒\s*/, '')
  const request = turn.correction?.text || turn.text
  if (request.includes(body)) return body
  const direct = body.replace(
    /(^|[，,。！!？?]\s*)(?:请)?提醒用户[：:\s]*(?=[^，,。！!？?：:\s])/gu,
    '$1请',
  )
  // With more than one possible cause a fixed “just entered” preamble
  // can be wrong. Keep the action only when both halves are traceable.
  if (rule?.fields?.length) {
    const parts = /^(.+?)[，,。]\s*(请(.+?))[。！!]?$/u.exec(direct)
    if (
      parts &&
      request.includes(parts[3]!) &&
      rule.where.some((f) => f.op === 'eq' && !!f.value && parts[1]!.includes(f.value))
    )
      return direct.slice(direct.lastIndexOf(parts[2]!))
  }
  return direct
}
