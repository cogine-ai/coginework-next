/** UI language belongs to a client. It is never a workspace or account setting. */
export type Language = 'en' | 'zh-CN'
/** Optional presentation fields on host views. The canonical fields remain
 * usable by older clients and independent of any one device's preferences. */
export type Translations<T> = Partial<Record<Language, T>>
export type LanguagePreference = Language | 'auto'
export type LanguageState = { preference: LanguagePreference; language: Language }

export function languagePreference(value: unknown): LanguagePreference {
  return value === 'en' || value === 'zh-CN' ? value : 'auto'
}

export function languageFor(preference: LanguagePreference, system?: string): Language {
  if (preference !== 'auto') return preference
  return /^zh(?:[-_]|$)/i.test(system ?? '') ? 'zh-CN' : 'en'
}

/** Only the template is parsed. User names, paths and other values stay opaque. */
export function formatMessage(template: string, values: readonly unknown[]) {
  if (!values.length) return template
  return template.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)]))
}
