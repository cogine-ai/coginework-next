import { setEditorLanguage } from '../i18n/language.ts'
import { tr } from '../i18n/files.ts'
import { createRoot } from 'react-dom/client'
import type { EditorInput, EditorEvent, LayoutProps } from './bridge.ts'

// One same-origin editor instance per document. Teardown releases its workers,
// styles, fonts and undo stack without retaining them in the conversation UI.
async function load(event: MessageEvent<EditorInput>) {
  if (
    event.origin !== location.origin ||
    event.source !== parent ||
    parent === window ||
    event.ports.length !== 1
  )
    return
  window.removeEventListener('message', load)
  const port = event.ports[0]!
  const report = (e: EditorEvent) => port.postMessage(e)
  const notify = (error: unknown) =>
    report({
      kind: 'error',
      detail: error instanceof Error ? error.message : tr('编辑器暂时无法打开此文件'),
    })
  const source = event.data
  setEditorLanguage(source.language)
  try {
    const { default: Editor } = await (/\.docx$/i.test(source.name)
      ? import('./word.tsx')
      : /\.pptx$/i.test(source.name)
        ? import('./slides.tsx')
        : import('./sheet.tsx'))
    const ready: LayoutProps['ready'] = (api) => {
      port.onmessage = async (e) => {
        if (e.data?.language === 'en' || e.data?.language === 'zh-CN') {
          setEditorLanguage(e.data.language)
          return
        }
        if (e.data !== 'save' || source.readOnly) return
        try {
          const data = await api.save()
          if (!data?.byteLength) throw Error(tr('编辑器没有返回文件，请保留当前页面。'))
          const bytes = new Uint8Array(data)
          port.postMessage({ kind: 'result', bytes }, [bytes.buffer])
        } catch (error) {
          notify(error)
        }
      }
      report({ kind: 'ready' })
    }
    createRoot(document.getElementById('office')!, { onUncaughtError: notify }).render(
      <Editor
        {...source}
        ready={ready}
        notify={notify}
        changed={() => report({ kind: 'dirty' })}
        request={() => {
          report({ kind: 'save' })
          return false
        }}
      />,
    )
  } catch (error) {
    notify(error)
  }
}
window.addEventListener('message', load)
