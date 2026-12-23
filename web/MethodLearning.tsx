import { tr } from './i18n/methods.ts'
import { missingFragments } from '../src/protocol/learning.ts'
import { useEffect, useState } from 'react'
import type { Turn } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'
import { useDesk } from './context.ts'

export function MethodLearning({ turn }: { turn: Turn }) {
  const { home, send, nav, toast, modal } = useDesk()
  const e = turn.experiment
  const [parent, setParent] = useState<Turn>()
  const [pending, setPending] = useState(false)
  const [sample, changeSample] = useState<string>()
  const [ready, confirm] = useState(false)
  const [failed, setFailed] = useState(false)
  const [refresh, reload] = useState(0)
  const source = e ? parent : turn
  const lesson = source?.lesson
  const current = home.methods.find((m) => m.id === lesson?.method.id)
  const sourceTask = e?.sourceTask,
    sourceTurn = e?.sourceTurn
  useEffect(() => {
    if (!sourceTask || !sourceTurn) return
    const ac = new AbortController()
    client
      .original(sourceTask, sourceTurn, ac.signal)
      .then((r) => {
        if (!ac.signal.aborted) {
          setParent(r.turn)
          setFailed(false)
        }
      })
      .catch(() => {
        if (!ac.signal.aborted) setFailed(true)
      })
    return () => ac.abort()
  }, [sourceTask, sourceTurn, refresh, current?.revision, turn.status])
  if (!lesson || !source)
    return e ? (
      <button className="quiet" onClick={() => (failed ? reload((n) => n + 1) : nav(e.sourceTask))}>
        {failed ? tr('重试载入方法依据') : tr('返回纠正任务')}
      </button>
    ) : null
  const { method, evidence, comparison, saved, dismissed } = lesson
  const previous = e && comparison?.turnId !== turn.id
  const stale = !current?.enabled || current.revision !== method.revision
  const open = !dismissed && !saved && !stale && !previous
  const proof = e?.draft
  const missing = e ? missingFragments(e) : []
  const finished = turn.status === 'done'
  const different =
    finished && !!proof && !!e.previous && !!e.proposed && e.previous !== e.proposed && !e.reason
  const affected = home.schedules.filter((s) => s.enabled && s.methodId === method.id)
  const fixed = affected.filter((s) => s.methodRevision)
  const latest = affected.filter((s) => !s.methodRevision)
  const run = async (choice: 'compare' | 'dismiss' | 'accept' | 'restore') => {
    const ref = { taskId: source.taskId, turnId: source.id, revision: method.revision }
    setPending(true)
    try {
      if (choice === 'compare') {
        const result = await send({ kind: 'method.compare', ...ref, sample: sample?.trim() })
        nav(result.taskId)
      } else if (choice === 'restore') {
        if (!current || !saved || current.revision !== saved) return
        const [prior] = await client.versions(method.id, method.revision)
        if (!prior) throw Error(tr('没有找到原版本。'))
        const { name, agentId, sourceTask, enabled, description, instructions } = prior
        const done = await send({
          kind: 'method.save',
          methodId: method.id,
          name,
          agentId,
          sourceTask,
          enabled,
          description,
          instructions,
          revision: saved,
        })
        toast(tr('已恢复为第 {0} 版，保留比较记录。', done.revision))
      } else {
        await send({ kind: 'method.decide', ...ref, choice, comparisonId: e ? turn.id : undefined })
        if (e) reload((n) => n + 1)
        toast(choice === 'accept' ? tr('已更新方法，原任务不变。') : tr('已搁置建议。'))
      }
      confirm(false)
    } catch (err) {
      toast(message(err))
    } finally {
      setPending(false)
    }
  }
  const verdict = dismissed
    ? tr('已搁置')
    : previous
      ? tr('已另试新材料')
      : saved
        ? tr('已采用为第 {0} 版', saved)
        : stale
          ? tr('方法已变化')
          : e
            ? tr('同一份材料，两版结果')
            : tr('两次提到相似的改动')
  const restore = saved && current?.revision === saved && !previous
  const impact = (
    <div className="learn-effect">
      <div>{tr('所有项目下次使用「{0}」时生效，已完成的任务保持原样。', method.name)}</div>
      {!!fixed.length && (
        <strong>
          {tr(
            '以下计划固定了版本，更新后将暂停，需重新确认。{0}',
            fixed.map((s) => s.name).join(tr('、')),
          )}
        </strong>
      )}
      {!!latest.length && (
        <div>{tr('这些计划会使用新版。{0}', latest.map((s) => s.name).join(tr('、')))}</div>
      )}
    </div>
  )
  return (
    <section className="review-result learning" aria-label={tr('方法改进')}>
      <strong>{verdict}</strong>
      <small>{tr('{0} · 第 {1} 版 · {2}', method.name, method.revision, lesson.project)}</small>
      <details open={!e && open}>
        <summary>{tr('查看两次纠正')}</summary>
        {evidence.map((q, i) => (
          <button className="quiet evidence-link" onClick={() => nav(q.taskId)} key={q.turnId}>
            {i + 1}　{q.quote} ↗
          </button>
        ))}
      </details>
      {e && proof && (
        <>
          <div className="learn-edit">
            <del>{proof.before}</del>
            <ins>{proof.after}</ins>
          </div>
          <div className="learn-evidence">
            <small>{tr('试用材料')}</small>
            <div>{proof.sample}</div>
          </div>
          <span>{tr('核对要点　{0}', proof.criterion)}</span>
          {!!missing.length && (
            <p className="learn-check">
              {tr('建议版未照录原结果中的「{0}」，请核对是否有遗漏。', missing.join(tr('」「')))}
            </p>
          )}
          {e.previous && e.proposed && (
            <div className="learn-grid">
              <div>
                <small>{tr('原方法')}</small>
                <div>{e.previous}</div>
              </div>
              <div>
                <small>{tr('建议版')}</small>
                <div>{e.proposed}</div>
              </div>
            </div>
          )}
        </>
      )}
      {e && open && !finished && turn.status === 'running' && (
        <div>{tr('各自独立作答，只读试用材料，不调用外部工具。')}</div>
      )}
      {open && !e && !comparison && (
        <small>
          {tr(
            '用当前模型拟一处改动。用新材料各试一遍，共最多三次请求。只发送方法、两句纠正和试用材料。',
          )}
        </small>
      )}
      {open && e && sample !== undefined && (
        <label>
          {tr('换一份材料')}
          <textarea
            rows={3}
            maxLength={1200}
            value={sample}
            placeholder={tr('只填新内容，不放答案。两版将各运行一次。')}
            onChange={(evt) => changeSample(evt.target.value)}
          />
        </label>
      )}
      {((open && different && sample === undefined) || (restore && ready)) && impact}
      <div className="learn-actions">
        {open && different && sample === undefined && (
          <button className="primary" disabled={pending} onClick={() => run('accept')}>
            {tr('采用这处修改')}
          </button>
        )}
        {open && !e && !comparison && (
          <button className="secondary" disabled={pending} onClick={() => run('compare')}>
            {tr('用新材料比较')}
          </button>
        )}
        {(!e || previous) && comparison && (
          <button className="secondary" onClick={() => nav(comparison.taskId)}>
            {tr('查看最新比较')}
          </button>
        )}
        {open &&
          e &&
          proof &&
          finished &&
          (sample === undefined ? (
            <button className="secondary" onClick={() => changeSample('')}>
              {tr('换材料再试')}
            </button>
          ) : (
            <>
              <button
                className="secondary"
                disabled={pending || sample.trim().length < 4}
                onClick={() => run('compare')}
              >
                {tr('比较两版')}
              </button>
              <button className="quiet" onClick={() => changeSample(undefined)}>
                {tr('取消')}
              </button>
            </>
          ))}
        {open && (!e || finished) && sample === undefined && (
          <button className="quiet" disabled={pending} onClick={() => run('dismiss')}>
            {tr('搁置建议')}
          </button>
        )}
        {restore &&
          (ready ? (
            <>
              <button className="secondary" disabled={pending} onClick={() => run('restore')}>
                {tr('确认恢复为新版本')}
              </button>
              <button className="quiet" onClick={() => confirm(false)}>
                {tr('取消')}
              </button>
            </>
          ) : (
            <button className="secondary" onClick={() => confirm(true)}>
              {tr('恢复第 {0} 版', method.revision)}
            </button>
          ))}
        {saved && !restore && (
          <button className="secondary" onClick={() => modal('methods')}>
            {tr('查看方法版本')}
          </button>
        )}
        {e && (
          <button className="quiet" onClick={() => nav(e.sourceTask)}>
            {tr('返回纠正任务')}
          </button>
        )}
      </div>
    </section>
  )
}
