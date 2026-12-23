import { tr } from '../i18n/files.ts'
import {
  pageEntries,
  controlNames,
  pageSample,
  type PageSample,
  type PageAction,
  type PageEntries,
} from '../../src/protocol/page.ts'

export type FrameView = {
  labels: string[]
  preview?: string
  sample?: PageSample
  operated?: string[]
}

export function mountPage(
  host: HTMLElement,
  html: string,
  entries: PageEntries,
  events: {
    ready: (view: FrameView) => void
    progress?: MessagePort
    error: (reason: string, observed?: string, sample?: PageSample) => void
    save?: (entries: PageEntries) => void
  },
  action?: PageAction,
  restored = false,
) {
  const frame = document.createElement('iframe')
  frame.className = 'html-view'
  frame.title = tr('交互成果')
  frame.sandbox.add('allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  frame.src = '/interactive-frame.html'
  let channel: MessagePort | undefined
  const timer = setTimeout(() => events.error(tr('页面未能及时启动，可重新打开或下载文件。')), 4500)
  const accept = (e: MessageEvent) => {
    if (
      e.source !== frame.contentWindow ||
      e.origin !== 'null' ||
      e.data?.kind !== 'cw-page-ready' ||
      !e.ports[0] ||
      channel
    )
      return
    window.removeEventListener('message', accept)
    channel = e.ports[0]
    channel.onmessage = ({ data }) => {
      if (data?.type === 'change') {
        const parsed = pageEntries.safeParse(data.entries)
        if (parsed.success) events.save?.(parsed.data)
        else events.error(tr('个人进度格式有误，未保存。'))
      } else if (data?.type === 'ready') {
        clearTimeout(timer)
        events.ready({
          labels: Array.isArray(data.labels)
            ? data.labels.filter((v: unknown) => typeof v === 'string').slice(0, 10)
            : [],
          preview: typeof data.preview === 'string' ? data.preview.slice(0, 160) : undefined,
          sample: pageSample.safeParse(data.sample).data,
          operated: controlNames.safeParse(data.operated).data,
        })
      } else if (data?.type === 'error' || data?.type === 'quota') {
        clearTimeout(timer)
        events.error(
          data.type === 'quota'
            ? tr('个人进度已超过 256 KB，最近的改动未保存。')
            : String(data.reason).slice(0, 250),
          typeof data.observed === 'string' ? data.observed.slice(0, 160) : undefined,
          pageSample.safeParse(data.sample).data,
        )
      }
    }
    channel.postMessage({ html, entries, action, restored }, events.progress ? [events.progress] : [])
  }
  window.addEventListener('message', accept)
  host.append(frame)
  return () => {
    clearTimeout(timer)
    window.removeEventListener('message', accept)
    channel?.close()
    frame.remove()
  }
}
