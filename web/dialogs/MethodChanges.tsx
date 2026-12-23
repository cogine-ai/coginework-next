import { commandName } from '../i18n/labels.ts'
import { tr } from '../i18n/methods.ts'
import { useLanguage } from '../i18n/language.ts'
import { useState, useEffect, useMemo } from 'react'
import { diffLines } from 'diff'
import type { Method } from '../../src/protocol/views.ts'
import { client, message } from '../state/session.ts'
function content(m: Method) {
  return (
    [
      tr('名称　{0}', m.name),
      tr('适用　{0}', m.description || tr('未指定')),
      tr(
        '指令　{0}',
        m.recipe ? tr('按保存的口径复算') : m.shortcut ? '/' + commandName(m.shortcut) : tr('使用模型'),
      ),
      tr('说明'),
      m.instructions,
    ].join('\n') + '\n'
  )
}
export function Changes({ before, after }: { before: Method; after: Method }) {
  const { language } = useLanguage()
  const changes = useMemo(
    () => diffLines(content(before), content(after), { timeout: 35, maxEditLength: 1000 }),
    [before, after, language],
  )
  if (!changes)
    return (
      <>
        <p>{tr('差异过多，请对照两个版本的原文。')}</p>
        {[before, after].map((m) => (
          <pre key={m.revision} className="diff source-diff">
            {tr('第 {0} 版\n{1}', m.revision, content(m))}
          </pre>
        ))}
      </>
    )
  if (!changes.some((c) => c.added || c.removed))
    return <small>{tr('两个版本的方法名称、说明和计算方式一致。')}</small>
  return (
    <pre aria-label={tr('方法内容差异')} className="diff source-diff">
      {changes.map((d, i) => (
        <span key={i} className={d.removed ? 'removed' : d.added ? 'added' : ''}>
          {d.removed ? '− ' : d.added ? '+ ' : ''}
          {d.value}
        </span>
      ))}
    </pre>
  )
}
export function ReviewVersion({ method, revision }: { method: Method; revision: number }) {
  const [open, show] = useState(false)
  const [before, load] = useState<Method>()
  const [error, warn] = useState('')
  useEffect(() => {
    if (!open || before) return
    const ac = new AbortController()
    warn('')
    void client
      .versions(method.id, revision, ac.signal)
      .then((rows) => {
        if (ac.signal.aborted) return
        const match = rows.find((m) => m.revision === revision)
        if (match) load(match)
        else warn(tr('找不到原来的版本，请先在方法库核对。'))
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [method.id, revision, open, before])
  return (
    <details className="prior-rules" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{tr('查看第 {0} 版到第 {1} 版的改动', revision, method.revision)}</summary>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : before ? (
        <Changes before={before} after={method} />
      ) : (
        <small>{tr('正在读取…')}</small>
      )}
    </details>
  )
}
