// Unify preview and calculation. Reject, rather than round, fractions of a cent.
export function parseCents(raw?: string): number | undefined {
  const text = (raw ?? '').trim().replace(/^[¥￥$]/, '')
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) return
  const [whole, fraction = ''] = text.replaceAll(',', '').split('.')
  return Number(whole + fraction.padEnd(2, '0'))
}
export const amountLimit = 1e14
export const yuan = (amount: number) =>
  amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
