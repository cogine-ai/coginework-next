import { tr } from './i18n/extensions.ts'
import { useId } from 'react'
import type { ToolsView } from '../src/protocol/extensions.ts'
import { suggestMapping, type Mapping } from '../src/protocol/connector-rules.ts'

type Props = {
  list: ToolsView[]
  allowed: string[]
  reads: string[]
  rows: Mapping[]
  onChange: (rows: Mapping[]) => void
}
export function ConnectorMapping({ list, allowed, reads, rows, onChange }: Props) {
  const id = useId()
  const writes = list.filter((t) => allowed.includes(t.name) && !reads.includes(t.name))
  if (!writes.length) return null
  return (
    <section className="connector-mapping">
      <small className="muted">
        {tr('带编号、版本和同名字段的更新会自动比对。字段名不同或回执有专门含义时，在这里指定。')}
      </small>
      {writes.map((w, index) => {
        const row = rows.find((m) => m.tool === w.name)
        const update = (m?: Mapping) =>
          onChange([...rows.filter((r) => r.tool !== w.name), ...(m ? [m] : [])])
        const read = list.find((t) => t.name === row?.read)
        const input = (name: keyof Mapping, label: string, choices?: string[]) => {
          const key = id + '-' + index + '-' + name
          return (
            <label className="field">
              {label}
              <input
                value={row?.[name] ?? ''}
                list={choices?.length ? key : undefined}
                onChange={(e) => row && update({ ...row, [name]: e.target.value })}
              />
              {choices?.length ? (
                <datalist id={key}>
                  {choices.map((k) => (
                    <option key={k} value={k} />
                  ))}
                </datalist>
              ) : null}
            </label>
          )
        }
        return (
          <div className="ext-tool" key={w.name}>
            <label className="toggle">
              <input
                type="checkbox"
                checked={!!row}
                onChange={() =>
                  update(
                    row
                      ? undefined
                      : suggestMapping(
                          w,
                          reads.length === 1 ? list.find((t) => t.name === reads[0]) : undefined,
                        ),
                  )
                }
              />
              {tr('指定 {0} 的核对方式', w.name)}
            </label>
            {row && (
              <>
                <label className="field">
                  {tr('写入前后用哪项只读查询核对')}
                  <select
                    value={reads.includes(row.read) ? row.read : ''}
                    onChange={(e) => update({ ...row, read: e.target.value })}
                  >
                    <option value="">{tr('仅指定回执')}</option>
                    {reads.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                {row.read && (
                  <>
                    <small>
                      {tr(
                        '请将提交参数与查回的字段配对。嵌套字段可填 data.id。无版本时，两个版本字段都留空。',
                      )}
                    </small>
                    <div className="mapping-fields">
                      {input('key', tr('对象参数'), w.inputs)}
                      {input('identity', tr('查回的编号'), read?.outputs)}
                      {input('revision', tr('版本参数'), w.inputs)}
                      {input('version', tr('查回的版本'), read?.outputs)}
                      {input('change', tr('要变更的参数'), w.inputs)}
                      {input('observed', tr('写后应相等的字段'), read?.outputs)}
                    </div>
                  </>
                )}
                {input('receipt', tr('回执字段{0}', row.read ? tr('（可选）') : ''), w.outputs)}
                {row.receipt && (
                  <>
                    <small>
                      {tr('数值与 true、false 按原类型核对。文本可加双引号。未声明的值需人工核对。')}
                    </small>
                    <div className="mapping-fields">
                      {input('confirmed', tr('成功值'))}
                      {input('rejected', tr('未执行值'))}
                      {input('queued', tr('排队值（可选）'))}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        )
      })}
    </section>
  )
}
