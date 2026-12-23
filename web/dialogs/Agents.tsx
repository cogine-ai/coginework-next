import { assistantName, assistantSummary, modelName, modelProvider } from '../i18n/labels.ts'
import { tr } from '../i18n/dialogs.ts'
import { ScopedPreferences, type Conditions } from './ScopedPreferences.tsx'
import { limitedPreference } from '../../src/protocol/memory.ts'
import { useState, useEffect } from 'react'
import { Check, Plus, SquarePen, RotateCcw } from 'lucide-react'
import type { Agent } from '../../src/protocol/views.ts'
import { Avatar, shortTime, IconButton } from '../ui.tsx'
import { useDesk } from '../context.ts'
import { message, client } from '../state/session.ts'
import { Page, Form } from './Page.tsx'

function PriorRules({
  id,
  instructions,
  append,
}: {
  id: string
  instructions: string
  append: (s: string) => void
}) {
  const [open, show] = useState(false)
  const [text, load] = useState<string>()
  const [error, warn] = useState('')
  const [selected, select] = useState('')
  useEffect(() => {
    if (!open || text !== undefined) return
    const ac = new AbortController()
    warn('')
    void client
      .legacyGuide(id, ac.signal)
      .then((guide) => {
        if (!ac.signal.aborted) load(guide.text)
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [id, open, text])
  const next = [instructions.trimEnd(), selected].filter(Boolean).join('\n\n')
  const tooLong = next.length > 16000
  return (
    <details
      className="prior-rules"
      onToggle={(e) => {
        show(e.currentTarget.open)
        select('')
      }}
    >
      <summary>{tr('查看旧版工作规则')}</summary>
      <p className="muted">{tr('选中要保留的内容，加入上方工作说明。只有保存后，助手才会使用它。')}</p>
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : text !== undefined ? (
        <>
          <textarea
            readOnly
            aria-label={tr('旧版工作规则原文')}
            rows={6}
            value={text}
            onSelect={(e) => {
              const target = e.currentTarget
              select(target.value.slice(target.selectionStart, target.selectionEnd).trim())
            }}
          />
          <div className="line">
            <small>
              {tooLong
                ? tr('合并后超出 16,000 字')
                : selected
                  ? tr('已选 {0} 字', selected.length)
                  : 'AGENTS.md'}
            </small>
            <span className="push" />
            <button
              type="button"
              className="secondary"
              disabled={!selected || tooLong}
              onClick={() => {
                append(next)
                select('')
              }}
            >
              {tr('加入工作说明')}
            </button>
          </div>
        </>
      ) : (
        <small>{tr('正在读取…')}</small>
      )}
    </details>
  )
}

export default function Agents() {
  const { home, agent, nav, send, act } = useDesk()
  const [edit, choose] = useState<Agent | 'new'>()
  const value = edit === 'new' ? undefined : edit
  const [name, setName] = useState('')
  const [memory, remember] = useState('')
  const [conditions, changeConditions] = useState<Conditions>([])
  const [history, versions] = useState<Awaited<ReturnType<typeof client.preferences>>>([])
  const [changes, profiles] = useState<Awaited<ReturnType<typeof client.profiles>>>([])
  const [restore, restoreTo] = useState('')
  const [chosen, select] = useState('')
  const [problem, warn] = useState('')
  const prior = history.find((r) => r.id === chosen)
  useEffect(() => {
    versions([])
    profiles([])
    restoreTo('')
    select('')
    warn('')
    if (!value) return
    const ac = new AbortController()
    void Promise.all([client.preferences(value.id, ac.signal), client.profiles(value.id, ac.signal)])
      .then(([rows, edits]) => {
        if (!ac.signal.aborted) {
          versions(rows)
          profiles(edits)
        }
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [value])
  const [instructions, setInstructions] = useState('')
  const [color, setColor] = useState<Agent['color']>('pine')
  const [model, setModel] = useState('')
  function start(entry?: Agent) {
    choose(entry ?? 'new')
    setName(entry?.name ?? '')
    remember(entry?.memory ?? '')
    changeConditions(
      entry?.conditions?.map(({ id, scope, target, expires, preference }) => ({
        id,
        scope,
        target,
        expires,
        preference,
      })) ?? [],
    )
    setInstructions(entry?.instructions ?? '')
    setColor(entry?.color ?? 'pine')
    setModel(entry?.model ?? '')
  }
  return (
    <Page title={edit ? (value ? tr('编辑助手') : tr('新建助手')) : tr('我的助手')}>
      {edit ? (
        <Form
          cancel={() => choose(undefined)}
          save={async () => {
            const r = await send({
              kind: 'agent.save',
              agentId: value?.id,
              name,
              memory,
              conditions,
              instructions,
              color,
              model: model || undefined,
              revision: value?.revision ?? 0,
            })
            if (value) choose(undefined)
            else nav(undefined, r.entityId)
          }}
        >
          <label className="field">
            {tr('名称')}
            <input
              autoFocus
              required
              maxLength={128}
              value={name}
              onChange={(e) => {
                restoreTo('')
                setName(e.target.value)
              }}
            />
          </label>
          <div className="line">
            {(['iris', 'pine', 'clay', 'blue', 'plum'] as const).map((c) => (
              <button
                type="button"
                key={c}
                className={'swatch avatar ' + c}
                aria-label={c}
                title={c}
                onClick={() => setColor(c)}
              >
                {color === c && <Check />}
              </button>
            ))}
          </div>
          <label className="field">
            {tr('默认模型')}
            <select value={model} onChange={(e) => setModel(e.target.value)}>
              <option value="">{tr('随主机设置')}</option>
              {home.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {modelProvider(m)} · {modelName(m)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {tr('工作说明')}
            <textarea
              value={instructions}
              onChange={(e) => {
                restoreTo('')
                setInstructions(e.target.value)
              }}
              maxLength={16000}
              placeholder={tr('助手擅长什么，如何处理材料…')}
              rows={4}
            />
          </label>
          {value?.legacy?.guideHash && (
            <PriorRules
              key={value.id}
              id={value.id}
              instructions={instructions}
              append={(s) => {
                restoreTo('')
                setInstructions(s)
              }}
            />
          )}
          {!!changes.length && value && (
            <label className="field">
              {tr('工作说明历史')}
              <select
                value={restore}
                onChange={(e) => {
                  const old = changes.find((c) => c.id === e.target.value)?.before ?? value
                  restoreTo(e.target.value)
                  setName(old.name)
                  setInstructions(old.instructions)
                }}
              >
                <option value="">{tr('当前名称和说明')}</option>
                {changes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {tr(
                      '第 {0} 版修改前 · {1} · {2} · {3}',
                      c.revision,
                      c.before.name,
                      c.source ? tr('对话') : tr('手动编辑'),
                      shortTime(c.created),
                    )}
                  </option>
                ))}
              </select>
              <small>{tr('可先在上方查看原名称和说明，保存后生效。长期偏好不变。')}</small>
            </label>
          )}
          <label className="field">
            {tr('长期偏好')}
            <textarea
              maxLength={8000}
              value={memory}
              onChange={(e) => {
                select('')
                remember(e.target.value)
              }}
              placeholder={tr('例如，财务数字保留两位小数')}
              rows={3}
            />
          </label>
          {limitedPreference(memory) && (
            <small>
              {tr('含范围或期限的行不会作为通用偏好生效。请在下方单独设置适用范围和截止日。')}
            </small>
          )}
          <ScopedPreferences agentId={value?.id} rows={conditions} change={changeConditions} />
          {!!history.length && (
            <>
              <label className="field">
                {tr('偏好历史')}
                <select
                  value={chosen}
                  onChange={(e) => {
                    const row = history.find((r) => r.id === e.target.value)
                    select(e.target.value)
                    remember(row ? row.before : (value?.memory ?? ''))
                  }}
                >
                  <option value="">{tr('当前偏好')}</option>
                  {history.map((h) => (
                    <option value={h.id} key={h.id}>
                      {tr(
                        '撤回到第 {0} 版修改前 · {1} · {2}',
                        h.revision,
                        shortTime(h.created),
                        h.source ? tr('对话') : tr('手动编辑'),
                      )}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {tr('选中后可在上方预览，点保存才会生效。')}
                {(prior ?? history[0])?.source && (
                  <button
                    className="quiet"
                    type="button"
                    onClick={() => nav((prior ?? history[0])?.source?.taskId)}
                  >
                    {tr('查看来源任务')}
                  </button>
                )}
              </small>
            </>
          )}
          {problem && <p className="error">{problem}</p>}
          {value && value.id !== 'default' && (
            <button
              type="button"
              className="quiet"
              onClick={async () => {
                await send({ kind: 'agent.archive', agentId: value.id, archived: !value.archived })
                choose(undefined)
              }}
            >
              {value.archived ? tr('恢复助手') : tr('归档助手')}
            </button>
          )}
        </Form>
      ) : (
        <>
          <p className="muted">{tr('每位助手拥有自己的工作说明、方法和历史。')}</p>
          {home.agents.map((a) => (
            <div className="directory-row" key={a.id}>
              <button className="pick-row" disabled={a.archived} onClick={() => nav(undefined, a.id)}>
                <Avatar agent={a} />
                <span>
                  {assistantName(a)}
                  <small>
                    {home.agents.some((peer) => peer.id !== a.id && peer.name === a.name)
                      ? a.id.slice(-8) + ' · '
                      : ''}
                    {a.archived ? tr('已归档') : assistantSummary(a) || tr('通用工作助手')}
                  </small>
                </span>
                {agent.id === a.id && <Check />}
              </button>
              {a.archived ? (
                <IconButton
                  label={tr('恢复助手')}
                  onClick={() => act({ kind: 'agent.archive', agentId: a.id, archived: false })}
                >
                  <RotateCcw />
                </IconButton>
              ) : (
                <IconButton label={tr('编辑 {0}', assistantName(a))} onClick={() => start(a)}>
                  <SquarePen />
                </IconButton>
              )}
            </div>
          ))}
          <div className="actions">
            <button className="primary" onClick={() => start()}>
              <Plus />
              {tr('新建助手')}
            </button>
          </div>
        </>
      )}
    </Page>
  )
}
