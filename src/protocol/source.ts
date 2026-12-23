import type { Observation } from './views.ts'

// The same account of coverage is shown to the person and to the model.
export function coverage(o: Pick<Observation, 'content' | 'discussion' | 'more' | 'limited'>) {
  const page = {
    reference: '仅有引用，尚未读取正文',
    body: '返回了正文字段',
    text: '工具返回的资料',
    empty: '未返回可读资料',
  }[o.content]
  const discussion = {
    absent: '未提供讨论',
    some: '本页有讨论',
    empty: '本页讨论列表为空',
    unknown: '讨论范围未知',
  }[o.discussion]
  return [
    page,
    o.discussion === 'absent' && o.content === 'text' ? '' : discussion,
    o.more ? '来源还有后续内容' : '',
    o.limited ? '副本不完整' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
