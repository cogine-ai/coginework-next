import { watchLabel, hitLabel, describe } from '../i18n/tables.ts'
import { assistantName, modelName } from '../i18n/labels.ts'
import { tr } from '../i18n/dialogs.ts'
import { language } from '../i18n/language.ts'
import { WatchFields } from './WatchFields.tsx'
import { type Watch } from '../../src/protocol/watch.ts'
import { ReviewVersion } from './MethodChanges.tsx'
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
    <Page title={entry ? tr('编辑计划') : edit ? tr('新建计划') : tr('工作计划')}>
      {edit ? (
        <Form
          submit={remove ? tr('确认删除') : tr('保存计划')}
          disabled={!remove && !!watch && (!watch.key || (enabled && sample?.rule !== watch))}
          cancel={() => (fresh ? modal() : select(undefined))}
          save={async () => {
            if (!remove && enabled && watch && (!watch.key || sample?.rule !== watch))
              throw Error(tr('请先核对观测样本和条件。'))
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
            {tr('计划名称')}
            <input
              autoFocus
              value={name}
              required
              onChange={(e) => label(e.target.value)}
              placeholder={tr('例，每周五整理待办')}
            />
          </label>
          <label className="field">
            {tr('每次执行的工作')}
            <textarea
              rows={3}
              value={text}
              required
              onChange={(e) => body(e.target.value)}
              placeholder={tr('每次执行都会新建一个独立任务')}
            />
          </label>
          <div className="fields">
            <label className="field">
              {tr('助手')}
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
                      {assistantName(a)}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              {tr('模型')}
              <select value={model} onChange={(e) => modelId(e.target.value)}>
                <option value="">{tr('助手默认')}</option>
                {home.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {modelName(m)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="field">
            {tr('套用方法')}
            <select
              value={methodId}
              onChange={(e) => {
                const target = home.methods.find((m) => m.id === e.target.value)
                method(e.target.value)
                pinVersion(target?.revision)
                if (!text && target?.recipe) body(tr('/统计'))
                else if (recipe && (text === '/统计' || text === '/analyze') && !target?.recipe)
                  body('')
              }}
            >
              <option value="">{tr('不使用')}</option>
              {methodId && !selected?.enabled && (
                <option value={methodId} disabled>
                  {tr('方法已停用，请重新选择')}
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
            {recipe && (
              <small>{tr('设置来源文件，工作要求填 /统计，即可本地复算。{0}', describe(recipe))}</small>
            )}
          </label>
          {selected?.enabled && (
            <section className="method-policy">
              <label className="toggle">
                <input
                  type="checkbox"
                  checked={pin !== undefined}
                  onChange={(e) => pinVersion(e.target.checked ? selected.revision : undefined)}
                />
                {tr('方法更新后暂停计划，等我确认')}
              </label>
              {pin && pin !== selected.revision ? (
                <>
                  <ReviewVersion key={selected.id + '_' + pin} method={selected} revision={pin} />
                  <div className="line">
                    <small>{tr('原来用第 {0} 版，请核对新版后再启用。', pin)}</small>
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => pinVersion(selected.revision)}
                    >
                      {tr('改用第 {0} 版', selected.revision)}
                    </button>
                  </div>
                </>
              ) : (
                <small>{pin ? tr('按第 {0} 版执行。', pin) : tr('每次执行会使用最新版本。')}</small>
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
              {tr('仅一次')}
            </button>
            <button
              type="button"
              className={'pill ' + (!once ? 'selected' : '')}
              aria-pressed={!once}
              onClick={() => doOnce(false)}
            >
              {tr('周期执行')}
            </button>
          </div>
          {once ? (
            <label className="field">
              {tr('执行时间（本地）')}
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
                  ['0 9 * * 1-5', tr('工作日 09:00')],
                  ['0 8 * * *', tr('每天 08:00')],
                  ['0 17 * * 5', tr('周五 17:00')],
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
                  {tr('周期（Cron）')}
                  <input required value={cron} onChange={(e) => period(e.target.value)} />
                </label>
                <label className="field">
                  {tr('时区')}
                  <input required value={timezone} onChange={(e) => zone(e.target.value)} />
                </label>
              </div>
            </>
          )}
          {source ? (
            <>
              <div className="line">
                <span className="ellipsis">
                  {home.roots.find((r) => r.id === source.rootId)?.name ?? tr('请重新关联')} /{' '}
                  {source.path}
                </span>
                <span className="push" />
                <button type="button" className="quiet" onClick={() => pick(true)}>
                  {tr('更换文件')}
                </button>
                <button type="button" className="quiet danger" onClick={() => setSource(undefined)}>
                  {tr('移除')}
                </button>
              </div>
              {!once && (
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={source.whenChanged}
                    onChange={(e) => setSource({ ...source, whenChanged: e.target.checked })}
                  />
                  {tr('仅文件内容变化时执行')}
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
              {tr('指定每次读取的文件')}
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
              {tr('结果投递到')}
              <select value={routeId} onChange={(e) => setRoute(e.target.value)}>
                <option value="">{tr('仅工作台')}</option>
                {home.channels?.routes
                  .filter((r) => r.id === routeId || (r.enabled && r.available))
                  .map((r) => (
                    <option key={r.id} value={r.id} disabled={!r.enabled || !r.available}>
                      {r.label} ·{' '}
                      {!r.enabled || !r.available
                        ? tr('已断开')
                        : r.files
                          ? tr('含文件')
                          : tr('仅文字')}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {shortcutOf(text) === '提醒' && !methodId && (
            <small>{tr('这条提醒由主机直接执行，不调用模型。')}</small>
          )}
          <div className="line">
            <label className="toggle">
              <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
              {tr('自动执行')}
            </label>
            <span className="push" />
            {entry && (
              <button type="button" className="quiet danger" onClick={() => confirm(!remove)}>
                <Trash2 />
                {remove ? tr('取消删除') : tr('删除计划')}
              </button>
            )}
          </div>
        </Form>
      ) : (
        <>
          <p className="muted">
            {tr('主机运行期间按计划执行。主机重新启动后，每项错过的计划只补跑一次。')}
          </p>
          {home.schedules.map((s) => (
            <div className="directory-row" key={s.id}>
              <button className="pick-row" onClick={() => start(s)}>
                <CalendarDays />
                <span>
                  {s.name}
                  <small>
                    {s.sourceWait
                      ? tr('{0} · 已暂停，原路径恢复后继续检查', s.sourceWait)
                      : (s.last?.error ??
                        (s.next
                          ? tr('下次 {0}（本地）', new Date(s.next).toLocaleString(language()))
                          : s.completed
                            ? tr('已执行')
                            : tr('已暂停')))}
                    {s.methodRevision &&
                      !s.completed &&
                      home.methods.find((m) => m.id === s.methodId)?.revision !== s.methodRevision && (
                        <>{tr(' · 方法变更，待确认')}</>
                      )}
                    {s.source && (
                      <>
                        {' · ' + s.source.path}
                        {s.source.watch
                          ? ' · ' + watchLabel(s.source.watch)
                          : s.source.whenChanged
                            ? tr(' · 有变化才执行')
                            : ''}
                        {s.last?.hit && <>{tr(' · 上次命中 {0}', hitLabel(s.last.hit))}</>}
                      </>
                    )}
                    {s.last?.state === 'active' && (
                      <>
                        {tr(' · 正在处理 ')}
                        {s.last.hash?.slice(0, 8)}
                      </>
                    )}
                    {s.retryAt && !s.sourceWait && (
                      <>{tr(' · {0} 补跑一次', new Date(s.retryAt).toLocaleString(language()))}</>
                    )}
                    {s.last?.retried && <>{tr(' · 已补跑一次')}</>}
                    {s.checkedAt &&
                      s.source?.whenChanged &&
                      !s.source.watch &&
                      !s.sourceWait &&
                      s.checkedAt !== s.last?.time &&
                      (s.last?.hash && s.last.hash !== s.observedHash ? (
                        <>
                          {tr(' · 已发现另一版 ')}
                          {s.observedHash?.slice(0, 8)}
                        </>
                      ) : (
                        <>{tr(' · 此后无新变化')}</>
                      ))}
                    {s.success?.hash && <>{tr(' · 上次成功 {0}', s.success.hash.slice(0, 8))}</>}
                  </small>
                </span>
              </button>
              {s.last?.taskId && (
                <IconButton label={tr('查看上次结果')} onClick={() => nav(s.last?.taskId)}>
                  <FileClock />
                </IconButton>
              )}
              <IconButton
                label={s.source?.watch ? tr('立即检查新命中') : tr('立即执行')}
                disabled={s.last?.state === 'active'}
                onClick={() => act({ kind: 'schedule.run', scheduleId: s.id }, tr('已创建执行任务'))}
              >
                <Play />
              </IconButton>
            </div>
          ))}
          <div className="actions">
            <button className="primary" onClick={() => start()}>
              <Plus />
              {tr('新建计划')}
            </button>
          </div>
        </>
      )}
    </Page>
  )
}
