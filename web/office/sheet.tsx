import { XlsxEditor } from '@betteroffice/xlsx-react'
import zhCN from '@betteroffice/xlsx-i18n/zh-CN'
import { common, type LayoutProps } from './bridge.ts'
export default function Sheet(props: LayoutProps) {
  return <XlsxEditor {...common(props)} file={props.bytes} i18n={zhCN} onError={props.notify} />
}
