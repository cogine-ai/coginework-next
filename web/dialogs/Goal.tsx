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
      <p className="wrap">验收条件 · {g.target}</p>
      <p className="muted">
        {g.attempts} / {g.limit} 次 ·{' '}
        {g.reason ??
          {
            review: '已到复核点',
            active: active ? '正在执行' : '等待推进',
            met: '已验收',
            stopped: '已停止',
          }[g.state]}
      </p>
      {(!!g.usedTokens || !!g.reviewTokens || !!g.incomplete) && (
        <small className="muted">
          {g.usedTokens ? '累计已报告 ' + g.usedTokens.toLocaleString() + ' tokens' : '暂无已报告用量'}
          {g.incomplete ? ' · ' + g.incomplete + ' 次报告不完整' : ''}
          {g.reviewTokens ? ' · 每 ' + g.reviewTokens.toLocaleString() + ' tokens 复核一次' : ''}
        </small>
      )}
      {g.progress && (
        <div className="goal-evidence">
          <strong>最近进展</strong>
          <p className="plain">{g.progress.evidence}</p>
          {g.progress.next && <p className="plain">下一步 · {g.progress.next}</p>}
        </div>
      )}
      {g.evidence && <p className="plain">{g.evidence}</p>}
    </>
  )
  const autoOption = (
    <>
      <label className="toggle">
        <input type="checkbox" checked={automatic} onChange={(e) => delegate(e.target.checked)} />
        {current ? '在剩余次数内自动推进' : '立即开始，在次数上限内自动推进'}
      </label>
      <small className="muted">
        仅在有新进展、下一步明确时继续。每次会调用模型，可能产生费用。需要你判断时会暂停。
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
    <Page title="任务目标">
      {summary}
      {!allowed ? null : stale ? (
        <div role="status" className="line">
          目标已有更新
          <button
            className="secondary"
            onClick={() => {
              back()
              sync(g)
            }}
          >
            核对最新进展
          </button>
        </div>
      ) : current ? (
        <Form
          submit={further ? (automatic ? '自动推进' : '继续一次') : stop ? '结束目标' : '确认达成'}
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
                补充要求
                <textarea
                  value={text}
                  maxLength={8000}
                  placeholder="可选，说明接下来需要核对的地方"
                  onChange={(e) => body(e.target.value)}
                />
              </label>
              {exhausted && (
                <label className="field">
                  追加尝试次数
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
                <small className="muted">继续后，下一次用量复核从本次确认处重新计算。</small>
              )}
              {autoOption}
            </>
          ) : (
            <>
              {!active && capable && (!exhausted || current.limit < 20) && (
                <button className="secondary" type="button" onClick={() => continuing(true)}>
                  <Play />
                  继续推进
                </button>
              )}
              <label className="field">
                {stop ? '结束说明' : '验收依据'}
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
                提前结束，暂未达成
              </label>
              {active && <small>确认达成需要等待本轮完成。提前结束将停止正在推进此目标的运行。</small>}
            </>
          )}
        </Form>
      ) : active ? (
        <p>等待本轮结束后可以设定新目标。</p>
      ) : (
        <Form
          submit={automatic ? '设定并开始' : '设定目标'}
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
            工作目标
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
            验收条件
            <input
              value={target}
              maxLength={1000}
              required
              onChange={(e) => criteria(e.target.value)}
              placeholder="例如，核对订单净额和两项退款"
            />
          </label>
          <label className="field">
            几次尝试后提示复核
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
                用量复核点（可选）
                <input
                  type="number"
                  value={usageGate}
                  min={1}
                  max={100000000}
                  step={1}
                  placeholder="每隔多少 tokens 暂停"
                  onChange={(e) => checkAt(e.target.value)}
                />
                <small>每轮结束时检查。累计达到设定值或报告不完整时暂停，单轮可能超过设定值。</small>
              </label>
              {autoOption}
            </>
          ) : (
            <p className="muted">当前使用本地工具。发送下一条消息将开始记录目标进展。</p>
          )}
        </Form>
      )}
    </Page>
  )
}
