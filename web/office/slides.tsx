import { useLanguage } from '../i18n/language.ts'
import { PptxEditor } from '@betteroffice/pptx-react'
import zhCN from '@betteroffice/pptx-i18n/zh-CN'
import { common, type LayoutProps } from './bridge.ts'

export default function Slides(props: LayoutProps) {
  const { language } = useLanguage()
  return (
    <PptxEditor
      {...common(props)}
      file={props.bytes}
      fontSource="bundled"
      fontLoading="on-demand"
      i18n={language === 'zh-CN' ? zhCN : undefined}
      onError={props.notify}
    />
  )
}
