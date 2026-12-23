import { comparisonLabel, exampleLabel, watchLabel, watchSummary } from '../i18n/tables.ts'
import { tr } from '../i18n/dialogs.ts'
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { operators, type Predicate } from '../../src/protocol/analysis.ts'
import { type Watch, type WatchPreview } from '../../src/protocol/watch.ts'
import type { Schedule } from '../../src/protocol/views.ts'
import { client, message } from '../state/session.ts'
import { IconButton } from '../ui.tsx'

export function WatchFields({
  source,
  set,
  onSample,
}: {
  source: NonNullable<Schedule['source']>
  set: (w: Watch | undefined) => void
  onSample: (p?: { rule: Watch; hash: string }) => void
}) {
  const { path, rootId, watch: rule } = source
  const [result, show] = useState<WatchPreview>()
  const [loading, pending] = useState(false)
  const [problem, warn] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    onSample()
    warn('')
    if (!rule) return
    pending(true)
    const controller = new AbortController()
    const signal = controller.signal
    const timer = setTimeout(
      async () => {
        try {
          const p = await client.previewWatch(rootId, path, rule.key ? rule : undefined, signal)
          if (signal.aborted) return
          show(p)
          pending(false)
          if (rule.key) onSample({ rule, hash: p.hash })
          else {
            const key =
              p.unique.find((k) => /编号|号码|单号|编码|批次|id$|key$/i.test(k)) ??
              p.unique[0] ??
              p.columns[0]
            if (key) set({ ...rule, key })
          }
        } catch (e) {
          if (!signal.aborted) {
            pending(false)
            warn(message(e))
          }
        }
      },
      rule.key ? 180 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [rule, rootId, path, revision, onSample])
  if (!/\.(?:[ct]sv|json|xlsx)$/i.test(path)) return null
  if (!rule)
    return (
      <button type="button" className="secondary" onClick={() => set({ key: '', where: [] })}>
        {tr('只在特定记录变化时执行')}
      </button>
    )
  const columns = result?.columns ?? []
  const options = columns.map((name) => <option key={name}>{name}</option>)
  const change = (i: number, patch: Partial<Predicate>) =>
    set({ ...rule, where: rule.where.map((f, j) => (i === j ? { ...f, ...patch } : f)) })
  return (
    <section aria-label={tr('观察记录')} className="watch-fields">
      <div className="line">
        <strong>{tr('按记录判断')}</strong>
        <span className="push" />
        <button type="button" className="quiet" onClick={() => set(undefined)}>
          {tr('改回整份文件')}
        </button>
      </div>
      <div className="fields">
        <label className="field">
          {tr('唯一编号列')}
          <select
            required
            value={rule.key}
            onChange={(e) =>
              set({
                ...rule,
                key: e.target.value,
                fields: rule.fields?.filter((s) => s !== e.target.value),
              })
            }
          >
            {options}
          </select>
        </label>
        <label className="field">
          {tr('触发时机')}
          <select
            value={rule.event ?? 'match'}
            onChange={(e) =>
              set({ ...rule, event: e.target.value === 'leave' ? 'leave' : 'match', fields: undefined })
            }
          >
            <option value="match">{tr('新符合条件')}</option>
            <option value="leave">{tr('不再符合或消失')}</option>
          </select>
        </label>
      </div>
      {rule.where.map((f, i) => (
        <div className="watch-filter" key={i}>
          <select
            aria-label={tr('判断列 {0}', i + 1)}
            value={f.column}
            onChange={(e) => change(i, { column: e.target.value })}
          >
            {options}
          </select>
          <select
            aria-label={tr('比较方式 {0}', i + 1)}
            value={f.op}
            onChange={(e) => change(i, { op: e.target.value as Predicate['op'] })}
          >
            {operators.map((op) => (
              <option value={op} key={op}>
                {comparisonLabel(op)}
              </option>
            ))}
          </select>
          <input
            aria-label={tr('条件值 {0}', i + 1)}
            value={f.value}
            placeholder={tr('值')}
            maxLength={200}
            onChange={(e) => change(i, { value: e.target.value })}
          />
          <IconButton
            label={tr('移除条件 {0}', i + 1)}
            onClick={() => set({ ...rule, where: rule.where.filter((_, j) => j !== i) })}
          >
            <X />
          </IconButton>
        </div>
      ))}
      <div className="line">
        <button
          type="button"
          className="secondary"
          disabled={!columns.length || rule.where.length >= 6}
          onClick={() =>
            set({
              ...rule,
              where: [
                ...rule.where,
                {
                  column:
                    columns.find((c) => c !== rule.key && !rule.where.some((f) => f.column === c)) ??
                    rule.key,
                  op: 'eq',
                  value: '',
                },
              ],
            })
          }
        >
          {tr('添加条件')}
        </button>
        {rule.where.length > 1 && <small>{tr('需同时满足')}</small>}
      </div>
      {rule.event !== 'leave' && columns.length > 1 && (
        <details>
          <summary>
            {tr(
              '符合条件后也跟踪指定列的变化{0}',
              rule.fields?.length ? ' · ' + rule.fields.length : '',
            )}
          </summary>
          <div className="watch-tracked">
            {columns
              .filter((k) => k !== rule.key)
              .map((k) => (
                <label key={k} className="toggle">
                  <input
                    type="checkbox"
                    checked={rule.fields?.includes(k) ?? false}
                    disabled={!!rule.fields && rule.fields.length >= 8 && !rule.fields.includes(k)}
                    onChange={(e) =>
                      set({
                        ...rule,
                        fields: e.target.checked
                          ? [...(rule.fields ?? []), k]
                          : rule.fields?.filter((v) => v !== k),
                      })
                    }
                  />
                  {k}
                </label>
              ))}
          </div>
        </details>
      )}
      {rule.key && <span>{watchLabel(rule)}</span>}
      {loading ? (
        <small aria-live="polite">{tr('正在读取样本…')}</small>
      ) : problem ? (
        <p className="error" role="alert">
          {problem}
        </p>
      ) : result && result.examples.length && rule.key ? (
        <div className="watch-preview" aria-live="polite">
          <strong>{watchSummary(result)}</strong>
          {result.examples.map((e) => (
            <span key={e.key}>{exampleLabel(e)}</span>
          ))}
          <small>
            {tr(
              '调整行序和无关列不会启动任务。{0}',
              rule.event === 'leave' ? tr('任务只收到离开的编号。') : tr('任务只收到命中的行。'),
            )}
          </small>
        </div>
      ) : (
        <span>
          {result && result.count === 0 ? tr('当前没有数据行，先记录表头。') : tr('正在读取样本…')}
        </span>
      )}
      <button type="button" className="quiet" onClick={() => refresh((n) => n + 1)}>
        {tr('重新核对样本')}
      </button>
    </section>
  )
}
