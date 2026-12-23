import { Languages } from 'lucide-react'
import { setLanguage, useLanguage } from './language.ts'

export function LanguageSelect() {
  const { language, preference } = useLanguage()
  const chinese = language === 'zh-CN'
  return (
    <label className="field language-select">
      <span className="line">
        <Languages size={16} aria-hidden="true" />
        {chinese ? '语言' : 'Language'}
      </span>
      <select value={preference} onChange={(e) => setLanguage(e.target.value)}>
        <option value="auto">{chinese ? '跟随系统' : 'Use system language'}</option>
        <option value="en" lang="en">
          English
        </option>
        <option value="zh-CN" lang="zh-CN">
          简体中文
        </option>
      </select>
    </label>
  )
}
