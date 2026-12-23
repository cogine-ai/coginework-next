import { useLanguage } from '../i18n/language.ts'
import { DocxEditor } from '@betteroffice/docx-react'
import { configureDefaultFonts } from '@betteroffice/docx/layout'
import * as fonts from '@betteroffice/fonts'
import zhCN from '@betteroffice/docx-i18n/zh-CN'
import '@betteroffice/docx-react/styles.css'
import { common, type LayoutProps } from './bridge.ts'

configureDefaultFonts({ fonts })
export default function Word(props: LayoutProps) {
  const { language } = useLanguage()
  return (
    <DocxEditor
      {...common(props)}
      documentBuffer={props.bytes}
      i18n={language === 'zh-CN' ? zhCN : undefined}
      author="CogineWork"
      onError={(error, info) => {
        if (!info?.recoverable) props.notify(error)
      }}
    />
  )
}
