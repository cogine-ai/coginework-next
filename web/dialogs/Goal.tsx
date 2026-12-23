import { tr } from '../i18n/dialogs.ts'
import { language } from '../i18n/language.ts'
import { useState } from 'react'
import { Play } from 'lucide-react'
import { useDesk } from '../context.ts'
import { Page, Form } from './Page.tsx'

export default function Goal() {
  const { item, send, modal, canEdit } = useDesk()
  const [text, body] = useState(''),
    [target, criteria] = useState(''),
    [limit, budget] = useState(3)
  const [usageGate, checkAt] = useState('')
  const [evidence, record] = useState(''),
    [stop, end] = useState(false)
  const [automatic, delegate] = useState(false)
  const [further, continuing] = useState(false)
  const [more, extend] = useState(1)
  const [initial, sync] = useState(item?.task.goal)
  if (!item) return null
  const { id: taskId, goal: g } = item.task
  const current = g && (g.state === 'active' || g.state === 'review') ? g : undefined
  const active = !!item.task.active
  const capable = item.task.model !== 'workbench'
  const allowed = canEdit && !item.task.archived
  const exhausted = current && current.attempts >= current.limit
  const stale = g?.id !== initial?.id || g?.revision !== initial?.revision
  const summary = g && (
    <>
      <h3 className="wrap">{g.text}</h3>
      <p className="wrap">{tr('验收条件 · {0}', g.target)}</p>
      <p className="muted">
        {tr(
          '{0} / {1} 次 · {2}',
          g.attempts,
          g.limit,
          g.reason ??
            {
              review: tr('已到复核点'),
              active: active ? tr('正在执行') : tr('等待推进'),
              met: tr('已验收'),
              stopped: tr('已停止'),
            }[g.state],
        )}
      </p>
      {(!!g.usedTokens || !!g.reviewTokens || !!g.incomplete) && (
        <small className="muted">
          {g.usedTokens
            ? tr('累计已报告 {0} tokens', g.usedTokens.toLocaleString(language()))
            : tr('暂无已报告用量')}
          {g.incomplete ? tr(' · {0} 次报告不完整', g.incomplete) : ''}
          {g.reviewTokens
            ? tr(' · 每 {0} tokens 复核一次', g.reviewTokens.toLocaleString(language()))
            : ''}
        </small>
      )}
      {g.progress && (
        <div className="goal-evidence">
          <strong>{tr('最近进展')}</strong>
          <p className="plain">{g.progress.evidence}</p>
          {g.progress.next && <p className="plain">{tr('下一步 · {0}', g.progress.next)}</p>}
        </div>
      )}
      {g.evidence && <p className="plain">{g.evidence}</p>}
    </>
  )
  const autoOption = (
    <>
      <label className="toggle">
        <input type="checkbox" checked={automatic} onChange={(e) => delegate(e.target.checked)} />
        {current ? tr('在剩余次数内自动推进') : tr('立即开始，在次数上限内自动推进')}
      </label>
      <small className="muted">
        {tr('仅在有新进展、下一步明确时继续。每次会调用模型，可能产生费用。需要你判断时会暂停。')}
      </small>
    </>
  )
  function back() {
    end(false)
    continuing(false)
    delegate(false)
    body('')
  }
  return (
    <Page title={tr('任务目标')}>
      {summary}
      {!allowed ? null : stale ? (
        <div role="status" className="line">
          {tr('目标已有更新')}
          <button
            className="secondary"
            onClick={() => {
              back()
              sync(g)
            }}
          >
            {tr('核对最新进展')}
          </button>
        </div>
      ) : current ? (
        <Form
          submit={
            further
              ? automatic
                ? tr('自动推进')
                : tr('继续一次')
              : stop
                ? tr('结束目标')
                : tr('确认达成')
          }
          cancel={further ? back : undefined}
          save={async () => {
            const ref = { taskId, goalId: current.id, revision: current.revision ?? 0 }
            if (further)
              await send({
                kind: 'goal.continue',
                ...ref,
                automatic,
                more: exhausted ? more : undefined,
                text,
              })
            else await send({ kind: 'goal.close', ...ref, verdict: stop ? 'stop' : 'accept', evidence })
            modal()
          }}
        >
          {further ? (
            <>
              <label className="field">
                {tr('补充要求')}
                <textarea
                  value={text}
                  maxLength={8000}
                  placeholder={tr('可选，说明接下来需要核对的地方')}
                  onChange={(e) => body(e.target.value)}
                />
              </label>
              {exhausted && (
                <label className="field">
                  {tr('追加尝试次数')}
                  <input
                    type="number"
                    required
                    value={more}
                    min={1}
                    max={20 - current.limit}
                    onChange={(e) => extend(Number(e.target.value))}
                  />
                </label>
              )}
              {current.reviewTokens && (
                <small className="muted">{tr('继续后，下一次用量复核从本次确认处重新计算。')}</small>
              )}
              {autoOption}
            </>
          ) : (
            <>
              {!active && capable && (!exhausted || current.limit < 20) && (
                <button className="secondary" type="button" onClick={() => continuing(true)}>
                  <Play />
                  {tr('继续推进')}
                </button>
              )}
              <label className="field">
                {stop ? tr('结束说明') : tr('验收依据')}
                <textarea
                  value={evidence}
                  rows={3}
                  onChange={(e) => record(e.target.value)}
                  required={!stop}
                  maxLength={2000}
                />
              </label>
              <label className="toggle">
                <input type="checkbox" checked={stop} onChange={(e) => end(e.target.checked)} />
                {tr('提前结束，暂未达成')}
              </label>
              {active && (
                <small>{tr('确认达成需要等待本轮完成。提前结束将停止正在推进此目标的运行。')}</small>
              )}
            </>
          )}
        </Form>
      ) : active ? (
        <p>{tr('等待本轮结束后可以设定新目标。')}</p>
      ) : (
        <Form
          submit={automatic ? tr('设定并开始') : tr('设定目标')}
          save={async () => {
            await send({
              kind: 'goal.set',
              taskId,
              text,
              target,
              limit,
              automatic,
              reviewTokens: usageGate ? Number(usageGate) : undefined,
            })
            modal()
          }}
        >
          <label className="field">
            {tr('工作目标')}
            <textarea
              autoFocus
              required
              value={text}
              rows={3}
              maxLength={3000}
              onChange={(e) => body(e.target.value)}
            />
          </label>
          <label className="field">
            {tr('验收条件')}
            <input
              value={target}
              maxLength={1000}
              required
              onChange={(e) => criteria(e.target.value)}
              placeholder={tr('例如，核对订单净额和两项退款')}
            />
          </label>
          <label className="field">
            {tr('几次尝试后提示复核')}
            <input
              type="number"
              required
              min={1}
              max={20}
              value={limit}
              onChange={(e) => budget(Number(e.target.value))}
            />
          </label>
          {capable ? (
            <>
              <label className="field">
                {tr('用量复核点（可选）')}
                <input
                  type="number"
                  value={usageGate}
                  min={1}
                  max={100000000}
                  step={1}
                  placeholder={tr('每隔多少 tokens 暂停')}
                  onChange={(e) => checkAt(e.target.value)}
                />
                <small>
                  {tr('每轮结束时检查。累计达到设定值或报告不完整时暂停，单轮可能超过设定值。')}
                </small>
              </label>
              {autoOption}
            </>
          ) : (
            <p className="muted">{tr('当前使用本地工具。发送下一条消息将开始记录目标进展。')}</p>
          )}
        </Form>
      )}
    </Page>
  )
}
