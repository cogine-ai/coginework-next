import { useLanguage } from '../i18n/language.ts'
import { XlsxEditor } from '@betteroffice/xlsx-react'
import zhCN from '@betteroffice/xlsx-i18n/zh-CN'
import { common, type LayoutProps } from './bridge.ts'
export default function Sheet(props: LayoutProps) {
  const { language } = useLanguage()
  return (
    <XlsxEditor
      {...common(props)}
      file={props.bytes}
      i18n={language === 'zh-CN' ? zhCN : undefined}
      onError={props.notify}
    />
  )
}
