import { WatchFields } from './WatchFields.tsx'
import { watchLabel, hitLabel, type Watch } from '../../src/protocol/watch.ts'
import { ReviewVersion } from './MethodChanges.tsx'
import { describe } from '../../src/protocol/analysis.ts'
import { Directories } from '../Directories.tsx'
import { useState } from 'react'
import { FileClock, Plus, Play, Trash2, CalendarDays } from 'lucide-react'
import { shortcutOf } from '../../src/protocol/shortcuts.ts'
import type { Schedule } from '../../src/protocol/views.ts'
import { IconButton } from '../ui.tsx'
import { useDesk } from '../context.ts'
import { Page, Form } from './Page.tsx'

function localDate(ms: number) {
  const d = new Date(ms)
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export default function Schedules({ fresh }: { fresh: boolean }) {
  const { agent, send, act, home, nav, modal } = useDesk()
  const [edit, select] = useState<Schedule | 'new' | undefined>(fresh ? 'new' : undefined)
  const entry = edit === 'new' ? undefined : edit
  const [name, label] = useState(''),
    [text, body] = useState('')
  const [once, doOnce] = useState(false)
  const [when, time] = useState(() => localDate(Date.now() + 3600000))
  const [routeId, setRoute] = useState('')
  const [source, setSource] = useState<Schedule['source']>()
  const [sample, preview] = useState<{ rule: Watch; hash: string }>()
  const watch = source?.whenChanged && !once ? source.watch : undefined
  const [picking, pick] = useState(false)
  const [cron, period] = useState('0 9 * * 1-5'),
    [timezone, zone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [agentId, assistant] = useState(agent.id),
    [methodId, method] = useState(''),
    [model, modelId] = useState('')
  const [enabled, enable] = useState(true),
    [remove, confirm] = useState(false)
  const [pin, pinVersion] = useState<number>()
  const selected = home.methods.find((m) => m.agentId === agentId && m.id === methodId)
  const recipe = selected?.recipe
  function start(s?: Schedule) {
    select(s ?? 'new')
    label(s?.name ?? '')
    body(s?.text ?? '')
    assistant(s?.agentId ?? agent.id)
    method(s?.methodId ?? '')
    pinVersion(s?.methodRevision)
    modelId(s?.model ?? '')
    doOnce(!!s?.runAt)
    time(localDate(s?.runAt ?? Date.now() + 3600000))
    setRoute(s?.routeId ?? '')
    setSource(s?.source)
    period(s?.cron ?? '0 9 * * 1-5')
    zone(s?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
    enable(s?.sourceWait ? true : (s?.enabled ?? true))
    confirm(false)
  }
  return (
    <Page title={entry ? '编辑计划' : edit ? '新建计划' : '工作计划'}>
      {edit ? (
        <Form
          submit={remove ? '确认删除' : '保存计划'}
          disabled={!remove && !!watch && (!watch.key || (enabled && sample?.rule !== watch))}
          cancel={() => (fresh ? modal() : select(undefined))}
          save={async () => {
            if (!remove && enabled && watch && (!watch.key || sample?.rule !== watch))
              throw Error('请先核对观测样本和条件。')
            if (remove && entry)
              await send({ kind: 'schedule.remove', scheduleId: entry.id, revision: entry.revision })
            else
              await send({
                kind: 'schedule.save',
                routeId: routeId || undefined,
                scheduleId: entry?.id,
                revision: entry?.revision ?? 0,
                name,
                text,
                cron: once ? undefined : cron,
                runAt: once ? new Date(when).getTime() : undefined,
                sampleHash: watch && enabled ? sample?.hash : undefined,
                source: source
                  ? { ...source, watch, whenChanged: source.whenChanged && !once }
                  : undefined,
                timezone: once ? Intl.DateTimeFormat().resolvedOptions().timeZone : timezone,
                enabled,
                agentId,
                methodId: methodId || undefined,
                methodRevision: methodId ? pin : undefined,
                model: model || undefined,
              })
            select(undefined)
          }}
        >
          <label className="field">
            计划名称
            <input
              autoFocus
              value={name}
              required
              onChange={(e) => label(e.target.value)}
              placeholder="例，每周五整理待办"
            />
          </label>
          <label className="field">
            每次执行的工作
            <textarea
              rows={3}
              value={text}
              required
              onChange={(e) => body(e.target.value)}
              placeholder="每次执行都会新建一个独立任务"
            />
          </label>
          <div className="fields">
            <label className="field">
              助手
              <select
                value={agentId}
                onChange={(e) => {
                  assistant(e.target.value)
                  method('')
                  pinVersion(undefined)
                }}
              >
                {home.agents
                  .filter((a) => !a.archived || a.id === agentId)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              模型
              <select value={model} onChange={(e) => modelId(e.target.value)}>
                <option value="">助手默认</option>
                {home.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">
            套用方法
            <select
              value={methodId}
              onChange={(e) => {
                const target = home.methods.find((m) => m.id === e.target.value)
                method(e.target.value)
                pinVersion(target?.revision)
                if (!text && target?.recipe) body('/统计')
                else if (recipe && text === '/统计' && !target?.recipe) body('')
              }}
            >
              <option value="">不使用</option>
              {methodId && !selected?.enabled && (
                <option value={methodId} disabled>
                  方法已停用，请重新选择
                </option>
              )}
              {home.methods
                .filter((m) => m.agentId === agentId && m.enabled)
                .map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
            </select>
            {recipe && <small>设置来源文件，工作要求填 /统计，即可本地复算。{describe(recipe)}</small>}
          </label>
          {selected?.enabled && (
            <section className="method-policy">
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={pin !== undefined}
                  onChange={(e) => pinVersion(e.target.checked ? selected.revision : undefined)}
                />
                方法更新后暂停计划，等我确认
              </label>
              {pin && pin !== selected.revision ? (
                <>
                  <ReviewVersion key={selected.id + '_' + pin} method={selected} revision={pin} />
                  <div className="line">
                    <small>原来用第 {pin} 版，请核对新版后再启用。</small>
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => pinVersion(selected.revision)}
                    >
                      改用第 {selected.revision} 版
                    </button>
                  </div>
                </>
              ) : (
                <small>{pin ? '按第 ' + pin + ' 版执行。' : '每次执行会使用最新版本。'}</small>
              )}
            </section>
          )}
          <div className="line">
            <button
              type="button"
              className={'pill ' + (once ? 'selected' : '')}
              aria-pressed={once}
              onClick={() => doOnce(true)}
            >
              仅一次
            </button>
            <button
              type="button"
              className={'pill ' + (!once ? 'selected' : '')}
              aria-pressed={!once}
              onClick={() => doOnce(false)}
            >
              周期执行
            </button>
          </div>
          {once ? (
            <label className="field">
              执行时间（本地）
              <input
                type="datetime-local"
                required
                value={when}
                onChange={(e) => time(e.target.value)}
              />
            </label>
          ) : (
            <>
              {' '}
              <div className="chips">
                {[
                  ['0 9 * * 1-5', '工作日 09:00'],
                  ['0 8 * * *', '每天 08:00'],
                  ['0 17 * * 5', '周五 17:00'],
                ].map(([value, title]) => (
                  <button
                    type="button"
                    className={'pill ' + (cron === value ? 'selected' : '')}
                    key={value}
                    onClick={() => period(value!)}
                  >
                    {title}
                  </button>
                ))}
              </div>
              <div className="fields">
                <label className="field">
                  周期（Cron）
                  <input required value={cron} onChange={(e) => period(e.target.value)} />
                </label>
                <label className="field">
                  时区
                  <input required value={timezone} onChange={(e) => zone(e.target.value)} />
                </label>
              </div>
            </>
          )}
          {source ? (
            <>
              <div className="line">
                <span className="ellipsis">
                  {home.roots.find((r) => r.id === source.rootId)?.name ?? '请重新关联'} / {source.path}
                </span>
                <span className="push" />
                <button type="button" className="quiet" onClick={() => pick(true)}>
                  更换文件
                </button>
                <button type="button" className="quiet danger" onClick={() => setSource(undefined)}>
                  移除
                </button>
              </div>
              {!once && (
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={source.whenChanged}
                    onChange={(e) => setSource({ ...source, whenChanged: e.target.checked })}
                  />
                  仅文件内容变化时执行
                </label>
              )}
              {!once && source.whenChanged && (
                <WatchFields
                  key={source.rootId + ':' + source.path}
                  source={source}
                  set={(watch) => setSource({ ...source, watch })}
                  onSample={preview}
                />
              )}
            </>
          ) : (
            <button type="button" className="secondary" onClick={() => pick(true)}>
              指定每次读取的文件
            </button>
          )}
          {picking && (
            <Directories
              sourceOnly
              close={() => pick(false)}
              roots={[]}
              change={() => {}}
              select={(r) => setSource({ rootId: r.rootId!, path: r.path!, whenChanged: !once })}
            />
          )}
          {(!!routeId || !!home.channels?.routes.length) && (
            <label className="field">
              结果投递到
              <select value={routeId} onChange={(e) => setRoute(e.target.value)}>
                <option value="">仅工作台</option>
                {home.channels?.routes
                  .filter((r) => r.id === routeId || (r.enabled && r.available))
                  .map((r) => (
                    <option key={r.id} value={r.id} disabled={!r.enabled || !r.available}>
                      {r.label} ·{' '}
                      {!r.enabled || !r.available ? '已断开' : r.files ? '含文件' : '仅文字'}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {shortcutOf(text) === '提醒' && !methodId && (
            <small>这条提醒由主机直接执行，不调用模型。</small>
          )}
          <div className="line">
            <label className="toggle">
              <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
              自动执行
            </label>
            <span className="push" />
            {entry && (
              <button type="button" className="quiet danger" onClick={() => confirm(!remove)}>
                <Trash2 />
                {remove ? '取消删除' : '删除计划'}
              </button>
            )}
          </div>
        </Form>
      ) : (
        <>
          <p className="muted">主机运行期间按计划执行。主机重新启动后，每项错过的计划只补跑一次。</p>
          {home.schedules.map((s) => (
            <div className="directory-row" key={s.id}>
              <button className="pick-row" onClick={() => start(s)}>
                <CalendarDays />
                <span>
                  {s.name}
                  <small>
                    {s.sourceWait
                      ? s.sourceWait + ' · 已暂停，原路径恢复后继续检查'
                      : (s.last?.error ??
                        (s.next
                          ? '下次 ' + new Date(s.next).toLocaleString('zh-CN') + '（本地）'
                          : s.completed
                            ? '已执行'
                            : '已暂停'))}
                    {s.methodRevision &&
                      !s.completed &&
                      home.methods.find((m) => m.id === s.methodId)?.revision !== s.methodRevision && (
                        <> · 方法变更，待确认</>
                      )}
                    {s.source && (
                      <>
                        {' · ' + s.source.path}
                        {s.source.watch
                          ? ' · ' + watchLabel(s.source.watch)
                          : s.source.whenChanged
                            ? ' · 有变化才执行'
                            : ''}
                        {s.last?.hit && <> · 上次命中 {hitLabel(s.last.hit)}</>}
                      </>
                    )}
                    {s.last?.state === 'active' && <> · 正在处理 {s.last.hash?.slice(0, 8)}</>}
                    {s.retryAt && !s.sourceWait && (
                      <> · {new Date(s.retryAt).toLocaleString('zh-CN')} 补跑一次</>
                    )}
                    {s.last?.retried && <> · 已补跑一次</>}
                    {s.checkedAt &&
                      s.source?.whenChanged &&
                      !s.source.watch &&
                      !s.sourceWait &&
                      s.checkedAt !== s.last?.time &&
                      (s.last?.hash && s.last.hash !== s.observedHash ? (
                        <> · 已发现另一版 {s.observedHash?.slice(0, 8)}</>
                      ) : (
                        <> · 此后无新变化</>
                      ))}
                    {s.success?.hash && <> · 上次成功 {s.success.hash.slice(0, 8)}</>}
                  </small>
                </span>
              </button>
              {s.last?.taskId && (
                <IconButton label="查看上次结果" onClick={() => nav(s.last?.taskId)}>
                  <FileClock />
                </IconButton>
              )}
              <IconButton
                label={s.source?.watch ? '立即检查新命中' : '立即执行'}
                disabled={s.last?.state === 'active'}
                onClick={() => act({ kind: 'schedule.run', scheduleId: s.id }, '已创建执行任务')}
              >
                <Play />
              </IconButton>
            </div>
          ))}
          <div className="actions">
            <button className="primary" onClick={() => start()}>
              <Plus />
              新建计划
            </button>
          </div>
        </>
      )}
    </Page>
  )
}
