export function localDay(now: Date) {
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-')
}
// A sentence with an explicit boundary must never silently become a global default.
export function limitedPreference(text: string) {
  return /(?:仅限|只限|仅此|(?:只在|仅在|仅对|只对).{0,18}(?:任务|项目|对话|会话|目录|工作区)|(?:本|该|这个|当前|本次|本条)(?:项目|目录|任务|工作区)|截止|截至|有效期|到期|[0-9]日[前止]|今天有效|仅今天|今天限定|临时例外|\b(?:until|expires?|today only|this (?:project|task) only|only (?:for|in) (?:this|the) (?:project|task|folder|conversation))\b)/iu.test(
    text,
  )
}
