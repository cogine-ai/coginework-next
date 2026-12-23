import type { ActionOf } from '../../src/protocol/commands.ts'
import { localDay } from '../../src/protocol/memory.ts'
import { Plus, Trash2 } from 'lucide-react'
import { useDesk } from '../context.ts'
import { IconButton } from '../ui.tsx'

export type Conditions = NonNullable<ActionOf<'agent.save'>['conditions']>

export function ScopedPreferences({
  agentId,
  rows,
  change,
}: {
  agentId?: string
  rows: Conditions
  change: (rows: Conditions) => void
}) {
  const { item, home, nav } = useDesk()
  const task = item?.task.agentId === agentId ? item?.task : undefined
  const current = home.agents.find((a) => a.id === agentId)
  const today = localDay(new Date())
  return (
    <details className="scope-editor">
      <summary>项目和临时偏好{rows.length ? ' · ' + rows.length : ''}</summary>
      <small>
        按主机日期生效到当天结束。项目偏好只用于单独连接该目录的任务。任务偏好只用于原对话。
      </small>
      {rows.map((p, i) => {
        const row = current?.conditions?.find((r) => r.id === p.id)
        const update = (next: Partial<Conditions[number]>) =>
          change(rows.map((r, j) => (i === j ? { ...r, ...next } : r)))
        const existing = p.scope === 'task' && p.target !== task?.id
        return (
          <fieldset key={p.id ?? i}>
            <legend>
              偏好 {i + 1}
              {p.expires && p.expires < today ? ' · 已过期' : ''}
            </legend>
            <label className="field">
              偏好内容
              <input
                required
                maxLength={600}
                value={p.preference}
                onChange={(e) => update({ preference: e.target.value })}
              />
            </label>
            <div className="line">
              <label className="field">
                适用范围
                <select
                  value={p.scope + '/' + (p.target ?? '')}
                  onChange={(e) => {
                    const [scope, target] = e.target.value.split('/')
                    update({ scope: scope as Conditions[number]['scope'], target: target || undefined })
                  }}
                >
                  <option value="assistant/">这位助手的所有任务</option>
                  {task && <option value={'task/' + task.id}>当前任务 · {task.title}</option>}
                  {existing && (
                    <option value={'task/' + p.target}>
                      原任务 · {home.tasks.find((t) => t.id === p.target)?.title ?? '仅原对话'}
                    </option>
                  )}
                  {home.roots.map((root) => (
                    <option key={root.id} value={'project/' + root.id}>
                      项目 · {root.name}
                      {home.roots.filter((r) => r.name === root.name).length > 1
                        ? ' · ' + root.path
                        : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                截至{p.scope !== 'assistant' ? '（可选）' : ''}
                <input
                  type="date"
                  required={p.scope === 'assistant'}
                  value={p.expires ?? ''}
                  onChange={(e) => update({ expires: e.target.value || undefined })}
                />
              </label>
            </div>
            <div className="actions">
              {row?.source && (
                <button type="button" className="quiet" onClick={() => nav(row.source?.taskId)}>
                  查看来源任务
                </button>
              )}
              <IconButton
                type="button"
                label={'删除偏好 ' + (i + 1)}
                onClick={() => change(rows.filter((_, j) => j !== i))}
              >
                <Trash2 />
              </IconButton>
            </div>
          </fieldset>
        )
      })}
      {rows.length < 48 && (
        <button
          className="quiet"
          type="button"
          onClick={() =>
            change([
              ...rows,
              task?.roots.length === 1
                ? { scope: 'project', target: task.roots[0], preference: '' }
                : { scope: 'assistant', expires: today, preference: '' },
            ])
          }
        >
          <Plus />
          添加偏好
        </button>
      )}
      <small>在下方保存助手后生效。</small>
    </details>
  )
}
