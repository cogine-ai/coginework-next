import { tr } from './i18n/conversation.ts'
import { useEffect, useState } from 'react'
import type { ModelWait } from '../src/protocol/views.ts'
import { Spinner } from './ui.tsx'

const label = {
  answer: '等待模型答复',
  thinking: '模型正在思考',
  arguments: '正在准备工具参数',
  deferred: '等待模型返回结果',
  compacting: '正在整理对话内容',
} as const

// One local clock on the visible turn. Slow models need no polling or writes
// to the transcript, and the sidebar does not render once per second.
export function ModelProgress({ wait }: { wait: ModelWait }) {
  const [now, tick] = useState(() => Date.now())
  useEffect(() => {
    const update = () => tick(Date.now())
    update()
    const timer = window.setInterval(update, 1000)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [wait])
  const seconds = Math.max(0, Math.floor((now - wait.since) / 1000))
  const remaining = Math.ceil(((wait.until ?? now) - now) / 1000)
  const retry = wait.phase === 'retry'
  const title =
    wait.phase === 'retry'
      ? remaining > 0
        ? tr('正在等待重试')
        : tr('正在准备重试')
      : tr(label[wait.phase])
  const elapsed =
    seconds < 60 ? tr('{0} 秒', seconds) : tr('{0} 分 {1} 秒', Math.floor(seconds / 60), seconds % 60)
  return (
    <span className="doing model-progress" role="status" aria-label={tr('模型进度')}>
      <Spinner />
      <span>
        {title}
        {!retry && wait.attempt > 1 ? tr(' · 第 {0} 次尝试', wait.attempt) : ''}
      </span>
      {retry && remaining > 1 ? (
        <small aria-live="off">{tr('{0} 秒后', remaining)}</small>
      ) : !retry && seconds > 0 ? (
        <small aria-live="off">{elapsed}</small>
      ) : null}
    </span>
  )
}
