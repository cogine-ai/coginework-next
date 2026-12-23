import { tr } from './i18n/workspace.ts'
import { Component, useSyncExternalStore, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Dialog, Spinner } from './ui.tsx'

// A single lazy module may be missing after a host upgrade or an interruption
// on a phone. Keep the editor, draft store and live session mounted.
class LocalBoundary extends Component<{ fallback: ReactNode; children: ReactNode }> {
  override state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

function Waiting({ close }: { close: () => void }) {
  const [show, open] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => open(true), 350)
    return () => clearTimeout(timer)
  }, [])
  if (!show) return null
  return (
    <Dialog title={tr('正在打开')} close={close}>
      <div className="line" role="status">
        <Spinner />
        {tr('正在从主机加载…')}
      </div>
    </Dialog>
  )
}

export function Deferred({
  children,
  close,
  pending,
}: {
  children: ReactNode
  close: () => void
  pending?: ReactNode
}) {
  return (
    <LocalBoundary
      fallback={
        <Dialog title={tr('此面板暂时无法打开')} close={close}>
          <div className="dialog-body">
            <p>{tr('可以先关闭面板继续工作。连接恢复后，重新加载工作台再试。')}</p>
            <div className="actions">
              <button className="quiet" onClick={close}>
                {tr('继续工作')}
              </button>
              <button className="secondary" onClick={() => location.reload()}>
                {tr('重新加载工作台')}
              </button>
            </div>
          </div>
        </Dialog>
      }
    >
      <Suspense fallback={pending ?? <Waiting close={close} />}>{children}</Suspense>
    </LocalBoundary>
  )
}

// Import once alongside the first history request. Read the resolved
// module synchronously at render time, including the live-to-final switch.
let renderer: typeof import('./Markdown.tsx').default | undefined
let loading: Promise<void> | undefined
const listeners = new Set<() => void>()
export function prepareAnswers() {
  loading ??= import('./Markdown.tsx').then(
    (m) => {
      renderer = m.default
      listeners.forEach((change) => change())
    },
    () => {
      loading = undefined
    },
  )
}
function subscribe(change: () => void) {
  if (renderer) return () => {}
  listeners.add(change)
  prepareAnswers()
  return () => {
    listeners.delete(change)
  }
}
const loaded = () => renderer
export function RichText({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const Markdown = useSyncExternalStore(subscribe, loaded)
  const plain = <div className="plain">{text}</div>
  return Markdown ? (
    <LocalBoundary fallback={plain}>
      <Markdown text={text} streaming={streaming} />
    </LocalBoundary>
  ) : (
    plain
  )
}
