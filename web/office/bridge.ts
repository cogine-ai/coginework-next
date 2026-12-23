import type { Language } from '../../src/protocol/language.ts'
export type EditorInput = { language: Language; bytes: Uint8Array; name: string; readOnly: boolean }
export type EditorEvent =
  | { kind: 'ready' | 'dirty' | 'save' }
  | { kind: 'result'; bytes: Uint8Array }
  | { kind: 'error'; detail: string }
export type LayoutProps = EditorInput & {
  ready: (api: { save: () => Promise<ArrayBuffer | Uint8Array | null> }) => void
  changed: () => void
  notify: (error: Error) => void
  request: () => false
}
export function common(props: LayoutProps) {
  return {
    readOnly: props.readOnly,
    fileName: props.name,
    onReady: props.ready,
    onDocumentChange: props.changed,
    onSaveRequest: props.request,
    downloadOnSave: false,
    style: { height: '100%', width: '100%' },
  }
}
