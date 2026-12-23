import { ReceiveGuide, ShareGuide } from './MethodGuide.tsx'
import { TryMethod } from './TryMethod.tsx'
import { useState, useEffect } from 'react'
import { Changes } from './MethodChanges.tsx'
import { describe, recipeFrom, relation } from '../../src/protocol/analysis.ts'
import { editionOf } from '../../src/protocol/delivery.ts'
import { FileClock, Plus, BookOpen } from 'lucide-react'
import { shortcutOf, shortcuts, templates, type Shortcut } from '../../src/protocol/shortcuts.ts'
import type { Method } from '../../src/protocol/views.ts'
import { shortTime, IconButton } from '../ui.tsx'
import { useDesk } from '../context.ts'
import { message, client } from '../state/session.ts'
import { Page, Form } from './Page.tsx'

export default function Methods({ source }: { source: boolean }) {
  const { agent, home, item, send, act, modal, nav, toast, modalTurn } = useDesk()
  const turn = source
    ? modalTurn
      ? item?.turns.find((t) => t.id === modalTurn)
      : item?.turns.findLast((t) => t.status === 'done')
    : undefined
  const reports = turn
    ? (item?.artifacts ?? []).flatMap((file) =>
        file.editions.flatMap((e) =>
          file.kind === 'analysis' && e.analysis && editionOf(e, turn)
            ? [{ id: file.id, version: e.version, name: file.name, spec: e.analysis }]
            : [],
        ),
      )
    : []
  const [transfer, openGuide] = useState<
    { kind: 'import'; method?: Method } | { kind: 'share'; method: Method }
  >()
  const [trial, tryMethod] = useState<Method>()
  const [pick, choose] = useState(reports.length ? 0 : -1)
  const [keep, retain] = useState<number[]>([])
  const report = reports[pick]
  const detected = reports.length
    ? undefined
    : turn?.steps.some((s) => s.name === 'summarize_table' && s.status === 'done')
      ? '表格'
      : turn?.model === 'workbench'
        ? shortcutOf(turn.text)
        : undefined
  const example = report
    ? {
        name: '分组统计',
        instructions:
          '先核对新表的表头和数值，按约定口径计算，交付含公式和明细的 Excel。说明纳入条数和总计。',
      }
    : detected
      ? templates[detected]
      : undefined
  const [shortcut, bind] = useState<Shortcut | undefined>(detected)
  const [edit, select] = useState<Method | 'new' | undefined>(source ? 'new' : undefined)
  const [prior, versions] = useState<Method[]>([])
  const [restore, preview] = useState<Method>()
  const [name, label] = useState(example?.name ?? (source ? (item?.task.title.slice(0, 64) ?? '') : ''))
  const [description, setDescription] = useState('')
  const [instructions, body] = useState(example?.instructions ?? '')
  const [on, enable] = useState(true)
  const row = edit === 'new' ? undefined : edit
  const recipe = row?.recipe ?? (report ? recipeFrom(report.spec, keep) : undefined)
  const methods = home.methods.filter((m) => m.agentId === agent.id)
  function start(m?: Method) {
    select(m ?? 'new')
    label(m?.name ?? '')
    setDescription(m?.description ?? '')
    body(m?.instructions ?? '')
    enable(m?.enabled ?? true)
    bind(m?.shortcut)
    versions([])
    preview(undefined)
  }
  useEffect(() => {
    if (!row) return
    const ac = new AbortController()
    void client
      .versions(row.id, undefined, ac.signal)
      .then((list) => {
        if (!ac.signal.aborted) versions(list)
      })
      .catch((e) => {
        if (!ac.signal.aborted) toast(message(e))
      })
    return () => ac.abort()
  }, [row, toast])
  if (transfer)
    return transfer.kind === 'import' ? (
      <ReceiveGuide
        method={transfer.method}
        back={() => {
          openGuide(undefined)
          select(undefined)
        }}
      />
    ) : (
      <ShareGuide method={transfer.method} back={() => openGuide(undefined)} />
    )
  if (trial) return <TryMethod method={trial} back={() => tryMethod(undefined)} />
  return (
    <Page title={edit ? (row ? '编辑方法' : '保存为方法') : '方法库'}>
      {edit ? (
        <Form
          cancel={() => (source ? modal() : select(undefined))}
          save={async () => {
            await send({
              kind: 'method.save',
              methodId: row?.id,
              agentId: agent.id,
              revision: row?.revision ?? 0,
              name,
              description,
              instructions,
              shortcut,
              enabled: on,
              sourceTask: row?.sourceTask ?? (source ? item?.task.id : undefined),
              fromTable: report ? { artifactId: report.id, version: report.version, keep } : undefined,
            })
            if (source) modal()
            else select(undefined)
            toast('已保存到 ' + agent.name + ' 的方法库')
          }}
        >
          {row && (
            <div className="actions">
              <button
                className="secondary"
                type="button"
                onClick={() => openGuide({ kind: 'share', method: row })}
              >
                分享已保存的做法
              </button>
              {row.guide && (
                <button
                  type="button"
                  className="quiet"
                  onClick={() => openGuide({ kind: 'import', method: row })}
                >
                  样例和本机依赖
                </button>
              )}
            </div>
          )}
          {reports.length > 0 && (
            <label className="field">
              复用的统计结果
              <select
                value={pick}
                onChange={(e) => {
                  choose(Number(e.target.value))
                  retain([])
                  bind(undefined)
                }}
              >
                {reports.map((r, i) => (
                  <option key={r.id + '-' + r.version} value={i}>
                    {i + 1} · {r.name} · 第 {r.version} 版
                  </option>
                ))}
                <option value="-1">只保存文字说明</option>
              </select>
            </label>
          )}
          {recipe ? (
            <section className="recipe-review">
              {report && !!report.spec.filters?.length && (
                <>
                  <strong>哪些条件每次都用？</strong>
                  {report.spec.filters.map((f, i) => (
                    <label className="toggle" key={i}>
                      <input
                        type="checkbox"
                        checked={keep.includes(i)}
                        onChange={(e) =>
                          retain(e.target.checked ? [...keep, i] : keep.filter((n) => n !== i))
                        }
                      />
                      {f.column} {relation[f.op]} {f.value || '空白'}
                    </label>
                  ))}
                  <small>没选的条件只用于原任务。</small>
                </>
              )}
              <p>
                <b>下次换表</b>　{describe(recipe)}
                {!recipe.filters?.length && ' · 包括全部记录'}
              </p>
              <small>
                添加一份新表，留空工作要求即可在本机复算。不会带入原文件、工作表名和数据。
                {row?.recipe && '要改计算口径，可从新结果另存方法。'}
              </small>
            </section>
          ) : (
            <p className="muted">保留可重复的做法。具体日期、文件和本次筛选条件可以留在原任务里。</p>
          )}
          <label className="field">
            方法名称
            <input
              autoFocus
              value={name}
              required
              maxLength={100}
              onChange={(e) => label(e.target.value)}
            />
          </label>
          <label className="field">
            适用场合
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={600}
              placeholder="例，每月订单复核"
            />
          </label>
          <label className="field">
            {recipe ? '给对话模型的补充说明' : '操作和检查方法'}
            <textarea
              required
              rows={recipe ? 3 : 6}
              value={instructions}
              onChange={(e) => body(e.target.value)}
              placeholder="说明输入、步骤、交付格式和复核方式…"
            />
          </label>
          {!recipe && (
            <label className="field">
              离线快捷指令
              <select
                value={shortcut ?? ''}
                onChange={(e) => {
                  const key = shortcuts.find((s) => s === e.target.value)
                  if (key && !instructions) body(templates[key].instructions)
                  bind(key)
                }}
              >
                <option value="">仅使用模型</option>
                {shortcuts.map((s) => (
                  <option key={s} value={s}>
                    /{s} · {templates[s].name}
                  </option>
                ))}
              </select>
              {shortcut && (
                <small>
                  离线时执行 /{shortcut}，模型模式则按上方说明工作。{templates[shortcut].hint}
                </small>
              )}
            </label>
          )}
          {prior.length > 1 && (
            <label className="field">
              恢复历史内容
              <select
                defaultValue=""
                onChange={(e) => {
                  const v = prior.find((m) => m.revision === Number(e.target.value))
                  preview(v)
                  const priorValue = v ?? row
                  if (priorValue) {
                    body(priorValue.instructions)
                    label(priorValue.name)
                    setDescription(priorValue.description)
                    bind(priorValue.shortcut)
                  }
                }}
              >
                <option value="">选择旧版本，保存后生成新版</option>
                {prior.map((v) => (
                  <option key={v.revision} value={v.revision}>
                    第 {v.revision} 版 · {shortTime(v.updated)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {row && restore && restore.revision !== row.revision && (
            <details className="prior-rules">
              <summary>比较当前版本与第 {restore.revision} 版</summary>
              <Changes before={row} after={restore} />
            </details>
          )}
          <label className="toggle">
            <input type="checkbox" checked={on} onChange={(e) => enable(e.target.checked)} />
            启用此方法
          </label>
        </Form>
      ) : (
        <>
          <p className="muted">
            {agent.name} 的常用方法。直接说“请使用……”并写出方法名，也可用新材料试用。
          </p>
          <button className="secondary" onClick={() => openGuide({ kind: 'import' })}>
            导入方法目录
          </button>
          {methods.map((m) => (
            <div className="directory-row" key={m.id}>
              <button className="pick-row" onClick={() => start(m)}>
                <BookOpen />
                <span>
                  {m.name}
                  <small>
                    {m.guide ? '有样例 · ' : ''}
                    {m.enabled ? '已启用' : '已停用'} · 第 {m.revision} 版 ·{' '}
                    {m.recipe ? describe(m.recipe) : m.description}
                  </small>
                </span>
              </button>
              {m.enabled && (
                <button className="quiet" onClick={() => tryMethod(m)}>
                  试用
                </button>
              )}
              {m.sourceTask && (
                <IconButton label="打开来源任务" onClick={() => nav(m.sourceTask)}>
                  <FileClock />
                </IconButton>
              )}
              <button
                className="quiet"
                onClick={() =>
                  act({
                    kind: 'method.save',
                    methodId: m.id,
                    revision: m.revision,
                    agentId: m.agentId,
                    name: m.name,
                    description: m.description,
                    instructions: m.instructions,
                    shortcut: m.shortcut,
                    sourceTask: m.sourceTask,
                    enabled: !m.enabled,
                  })
                }
              >
                {m.enabled ? '停用' : '启用'}
              </button>
            </div>
          ))}
          <div className="actions">
            <button className="primary" onClick={() => start()}>
              <Plus />
              新建方法
            </button>
          </div>
        </>
      )}
    </Page>
  )
}
