import { language } from './i18n/language.ts'
import { describe, comparisonLabel, operationLabel } from './i18n/tables.ts'
import { tr } from './i18n/editors.ts'
import { useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import {
  requiredColumns,
  bindColumns,
  type TableRecipe,
  functions,
  operators,
  type Analysis,
  type Metric,
} from '../src/protocol/analysis.ts'
import type { Resource } from '../src/protocol/views.ts'
import { envelope, type Command } from '../src/protocol/envelope.ts'
import { useDesk } from './context.ts'
import { Dialog, IconButton, Spinner } from './ui.tsx'
import { client, message } from './state/session.ts'

type Filter = NonNullable<Analysis['filters']>[number]
function replace<T>(list: T[], at: number, value: T) {
  return list.map((prev, i) => (i === at ? value : prev))
}

export function TableAnalysis({
  file,
  header,
  sheet,
  close,
}: {
  file: Resource
  header: string[]
  sheet?: string
  close: () => void
}) {
  const { item, home, agent, nav, session } = useDesk()
  const [group, setGroup] = useState(''),
    [sub, setSub] = useState('')
  const [metrics, measure] = useState<Metric[]>([])
  const [filters, filter] = useState<Filter[]>([])
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const pending = useRef<Command | undefined>(undefined)
  const headings = header.map((v) => v.trim())
  const names = headings.filter(
    (s, i) => s && s.length <= 160 && headings.indexOf(s) === i && headings.lastIndexOf(s) === i,
  )
  const recipes = home.methods.filter((m) => m.agentId === agent.id && m.enabled && m.recipe)
  const [picked, pick] = useState('')
  const [matches, match] = useState(new Map<string, string>())
  const current = recipes.find((m) => m.id === picked)?.recipe
  const missing = current ? requiredColumns(current).filter((key) => !names.includes(key)) : []
  function apply(spec: TableRecipe) {
    const [first = '', second = ''] = spec.groupBy ?? []
    setGroup(first)
    setSub(second)
    measure(spec.metrics ?? [])
    filter(spec.filters ?? [])
    pick('')
    match(new Map())
    warn('')
  }
  const taken = current ? requiredColumns(current).filter((name) => names.includes(name)) : []
  const columns = names.map((name) => <option key={name}>{name}</option>)
  const valid =
    !current &&
    metrics.every((m) => m.column && m.multiply !== '' && m.subtract !== '') &&
    filters.every((f) => f.column && (f.value.trim() || f.op === 'eq' || f.op === 'ne'))
  async function run() {
    const spec: Analysis = { sheet, groupBy: [group, sub].filter(Boolean), metrics, filters }
    const action = {
      kind: 'table.analyze',
      outputLanguage: language(),
      source: file.id,
      agentId: agent.id,
      taskId: item?.task.id,
      spec,
    } as const
    if (!pending.current || JSON.stringify(pending.current.action) !== JSON.stringify(action))
      pending.current = envelope(home, action)
    const cmd = pending.current
    warn('')
    lock(true)
    try {
      const receipt = await client.dispatch(cmd).catch(async (error) => {
        const status = await client.reconcile(cmd).catch(() => undefined)
        if (status?.state === 'accepted') return status.receipt
        throw error
      })
      session.refresh()
      nav(receipt.taskId)
    } catch (error) {
      warn(message(error))
    } finally {
      lock(false)
    }
  }
  return (
    <Dialog
      title={tr('分组统计')}
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="dialog-body table-analysis">
        <p className="muted ellipsis">
          {file.name}
          {sheet ? ' · ' + sheet : ''}
        </p>
        {names.length !== headings.length && <small>{tr('空白、重复或过长的列名已跳过。')}</small>}
        {recipes.length > 0 && (
          <section>
            <label className="field">
              {tr('套用统计方法')}
              <select
                value={current ? picked : ''}
                onChange={(e) => {
                  pick(e.target.value)
                  match(new Map())
                }}
              >
                <option value="">{tr('选择方法填入下方设置…')}</option>
                {recipes.map((m) => (
                  <option key={m.id} value={m.id}>
                    {tr('{0} · 第 {1} 版', m.name, m.revision)}
                  </option>
                ))}
              </select>
            </label>
            {current && (
              <div className="recipe-review">
                <p>{describe(current)}</p>
                {missing.length > 0 && <strong>{tr('表头有变化，请指定对应列')}</strong>}
                {missing.map((old) => (
                  <label key={old} className="field">
                    {tr('原列「{0}」对应', old)}
                    <select
                      value={matches.get(old) ?? ''}
                      onChange={(e) => match(new Map(matches).set(old, e.target.value))}
                    >
                      <option value="">{tr('选择新表中的列')}</option>
                      {names
                        .filter(
                          (name) =>
                            !taken.includes(name) &&
                            !missing.some((other) => other !== old && matches.get(other) === name),
                        )
                        .map((name) => (
                          <option key={name}>{name}</option>
                        ))}
                    </select>
                  </label>
                ))}
                <small>{tr('将替换下方设置。可以继续调整，不会修改原方法。')}</small>
                <div className="line">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => apply(bindColumns(current, matches))}
                    disabled={missing.some((old) => !matches.get(old))}
                  >
                    {tr('套用到本次统计')}
                  </button>
                  <button type="button" className="quiet" onClick={() => pick('')}>
                    {tr('保留原设置')}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}
        <section>
          <h3>{tr('分组')}</h3>
          <div className="line">
            <select
              aria-label={tr('第一分组')}
              value={group}
              onChange={(e) => {
                setGroup(e.target.value)
                setSub('')
              }}
            >
              <option value="">{tr('整张表')}</option>
              {columns}
            </select>
            {group && (
              <select aria-label={tr('第二分组')} value={sub} onChange={(e) => setSub(e.target.value)}>
                <option value="">{tr('不再细分')}</option>
                {names
                  .filter((s) => s !== group)
                  .map((name) => (
                    <option key={name}>{name}</option>
                  ))}
              </select>
            )}
          </div>
        </section>
        <section>
          <div className="line">
            <h3>{tr('筛选记录')}</h3>
            <span className="push" />
            <button
              type="button"
              className="quiet"
              disabled={filters.length >= 4}
              onClick={() => filter([...filters, { column: '', op: 'eq', value: '' }])}
            >
              <Plus />
              {tr('添加条件')}
            </button>
          </div>
          {filters.length === 0 && <small>{tr('包括全部记录')}</small>}
          {filters.map((f, i) => {
            const update = (next: Partial<Filter>) => filter(replace(filters, i, { ...f, ...next }))
            return (
              <div key={i} className="rule">
                <div className="line">
                  <select
                    aria-label={tr('筛选列 {0}', i + 1)}
                    value={f.column}
                    onChange={(e) => update({ column: e.target.value })}
                  >
                    <option value="">{tr('选择列')}</option>
                    {columns}
                  </select>
                  <select
                    aria-label={tr('条件 {0}', i + 1)}
                    value={f.op}
                    onChange={(e) => update({ op: e.target.value as Filter['op'] })}
                  >
                    {operators.map((op) => (
                      <option key={op} value={op}>
                        {comparisonLabel(op)}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    label={tr('移除条件 {0}', i + 1)}
                    onClick={() => filter(filters.filter((_, j) => i !== j))}
                  >
                    <X />
                  </IconButton>
                </div>
                <input
                  aria-label={tr('筛选值 {0}', i + 1)}
                  placeholder={
                    ['eq', 'ne'].includes(f.op) ? tr('输入匹配内容，留空匹配空白') : tr('输入匹配内容')
                  }
                  maxLength={200}
                  value={f.value}
                  onChange={(e) => update({ value: e.target.value })}
                />
              </div>
            )
          })}
        </section>
        <section>
          <div className="line">
            <h3>{tr('计算')}</h3>
            <span className="push" />
            <button
              type="button"
              className="quiet"
              disabled={metrics.length >= 4}
              onClick={() => measure([...metrics, { column: '', op: 'sum' }])}
            >
              <Plus />
              {tr('添加指标')}
            </button>
          </div>
          <small>{tr('自动统计记录数。可先逐行相乘或相减，再按组计算。')}</small>
          {metrics.map((m, i) => {
            const update = (next: Partial<Metric>) => measure(replace(metrics, i, { ...m, ...next }))
            const op =
              m.multiply !== undefined ? 'multiply' : m.subtract !== undefined ? 'subtract' : 'none'
            return (
              <div key={i} className="rule">
                <div className="line">
                  <select
                    aria-label={tr('指标列 {0}', i + 1)}
                    value={m.column}
                    onChange={(e) => update({ column: e.target.value })}
                  >
                    <option value="">{tr('选择列')}</option>
                    {columns}
                  </select>
                  <select
                    aria-label={tr('统计方式 {0}', i + 1)}
                    value={m.op}
                    onChange={(e) => update({ op: e.target.value as Metric['op'] })}
                  >
                    {functions.map((fn) => (
                      <option key={fn} value={fn}>
                        {operationLabel(fn)}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    label={tr('移除指标 {0}', i + 1)}
                    onClick={() => measure(metrics.filter((_, j) => i !== j))}
                  >
                    <X />
                  </IconButton>
                </div>
                <div className="line">
                  <select
                    aria-label={tr('逐行计算 {0}', i + 1)}
                    value={op}
                    onChange={(e) =>
                      update({
                        multiply: e.target.value === 'multiply' ? '' : undefined,
                        subtract: e.target.value === 'subtract' ? '' : undefined,
                      })
                    }
                  >
                    <option value="none">{tr('直接统计')}</option>
                    <option value="multiply">{tr('先乘以')}</option>
                    <option value="subtract">{tr('先减去')}</option>
                  </select>
                  {op !== 'none' && (
                    <select
                      aria-label={tr('另一列 {0}', i + 1)}
                      value={m[op]}
                      onChange={(e) => update({ [op]: e.target.value })}
                    >
                      <option value="">{tr('选择列')}</option>
                      {columns}
                    </select>
                  )}
                </div>
              </div>
            )
          })}
        </section>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="line actions">
          <small>{tr('本机处理 · {0}', item ? tr('在此任务中生成') : tr('在新任务中生成'))}</small>
          <span className="push" />
          <button className="primary" disabled={!valid || busy} onClick={() => void run()}>
            {busy && <Spinner />}
            {tr('生成 Excel')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
