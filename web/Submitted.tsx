import { Fragment } from 'react'
import { BookMarked, CornerDownRight, Paperclip, FileSearch } from 'lucide-react'
import { deliverables } from '../src/protocol/delivery.ts'
import type { Turn, Resource } from '../src/protocol/views.ts'
import { correctionsOf, turnFiles } from '../src/protocol/revisions.ts'
import { client } from './state/session.ts'
import { useDesk } from './context.ts'

const status = { received: '已收到', applied: '已交给模型', missed: '未赶上本轮' }

// Keep each receipt beside its own text and files. A later update may
// refer back to a particular attachment by number, even after reconnect.
export function Submitted({
  turn,
  resources,
}: {
  turn: Turn
  resources: ReadonlyMap<string, Resource>
}) {
  const { home, tool } = useDesk()
  const order = turnFiles(turn)
  const expected = turn.expected?.filter((f) => f.state !== 'cancelled') ?? []
  const targets = turn.originals?.filter((o) => o.stage !== 'cancelled') ?? []
  const revised = expected.filter((f) => f.state === 'verified').length
  const ready = targets.filter(
    (o) =>
      o.stage === 'draft' || o.stage === 'accepted' || o.stage === 'matched' || o.stage === 'applied',
  ).length
  const installed = targets.filter((o) => o.stage === 'applied' || o.stage === 'matched').length
  function buttons(ids?: string[], isUpdate = false) {
    if (!ids?.length) return null
    return (
      <div className="sent-files">
        {ids.map((id) => {
          const ref = resources.get(id)
          if (!ref) return null
          const label = ref.rootId
            ? (home.roots.find((r) => r.id === ref.rootId)?.name ?? '资料目录') + ' / ' + ref.path
            : ref.name
          const number = order.indexOf(id) + 1
          const duplicate = order.some(
            (other) => other !== id && resources.get(other)?.name === ref.name,
          )
          const displayNumber = turn.correction && order.length > 1
          return (
            <button
              className="file-link"
              key={id}
              onClick={() => tool({ type: 'resource', resource: ref })}
              title={'附件 ' + number + ' · ' + label + ' · ' + ref.hash.slice(0, 8)}
            >
              {displayNumber && <span className="sent-number">{number}</span>}
              {ref.mime.startsWith('image/') ? (
                <img src={client.asset(ref.id, true)} alt={(isUpdate ? '改口图片 ' : '') + ref.name} />
              ) : (
                <>
                  <Paperclip />
                  <span className="source-label">{label}</span>
                </>
              )}
              {duplicate && <small className="muted">{ref.hash.slice(0, 6)}</small>}
            </button>
          )
        })}
      </div>
    )
  }
  return (
    <div className="human">
      {turn.review && (
        <span className="method-badge">
          <FileSearch />
          独立复核
        </span>
      )}
      {turn.required && (
        <span className="method-badge">
          <Paperclip />
          {deliverables[turn.required].label}
        </span>
      )}
      {turn.skill && (
        <span className="method-badge" title={turn.skill.version}>
          <BookMarked />
          {turn.skill.name} · 技能
        </span>
      )}
      {turn.method && (
        <span className="method-badge">
          <BookMarked />
          {turn.method.name} · 第 {turn.method.revision} 版
        </span>
      )}

      {(!!turn.preferences?.length || !!turn.guides?.length) && (
        <details className="goal-input">
          <summary>
            本轮依据 ·{' '}
            {[
              turn.guides?.length && turn.guides.length + ' 份项目约定',
              turn.preferences?.length && turn.preferences.length + ' 条限定偏好',
            ]
              .filter(Boolean)
              .join(' · ')}
          </summary>
          {turn.guides?.map(({ resource, project, limited }) => (
            <p key={resource.id}>
              {project} / {resource.name} · {resource.hash.slice(0, 10)}
              {limited ? ' · 仅提示位置' : ''}
            </p>
          ))}
          {turn.preferences?.map((p) => {
            const rule = home.agents
              .flatMap((a) => a.conditions ?? [])
              .find((c) => c.id === p.id && c.revision === p.revision)
            return (
              <p key={p.id}>
                {p.scope === 'project' ? '本项目' : p.scope === 'task' ? '本任务' : '本助手'} · 第{' '}
                {p.revision} 版{p.expires ? ' · 截至 ' + p.expires : ''}
                {rule ? ' · ' + rule.preference : ''}
              </p>
            )
          })}
        </details>
      )}
      {buttons(turn.files)}
      {turn.refreshOf ? (
        <details className="goal-input">
          <summary>按新资料重算 · {turn.refreshOf.path}</summary>
          <p className="plain">{turn.text}</p>
        </details>
      ) : turn.goal?.automatic ? (
        <details className="goal-input">
          <summary>推进目标 · 第 {turn.goal.ordinal} 次</summary>
          <p className="plain">{turn.text}</p>
        </details>
      ) : (
        turn.text && <div className="user-bubble plain">{turn.text}</div>
      )}

      {correctionsOf(turn).map((change) => (
        <Fragment key={change.revision}>
          {buttons(change.files, true)}
          <div className="correction">
            <CornerDownRight />
            <span className="plain">
              {change.text}
              {change.required &&
                !change.text.includes(deliverables[change.required].label) &&
                ' · ' + deliverables[change.required].label}
              {change.required === null && change.text !== '取消指定交付文件' && ' · 已取消文件要求'}
              {' · '}
              {status[change.state]}
              {change.state === 'applied' && change.revision === turn.revision && (
                <>
                  {!!expected.length && (
                    <>
                      {' '}
                      · 已核对更新 {revised}/{expected.length}
                    </>
                  )}
                  {!!targets.length && (
                    <>
                      {' '}
                      · 已核对改稿 {ready}/{targets.length} · 原件已核对 {installed}/{targets.length}
                    </>
                  )}
                </>
              )}
            </span>
          </div>
        </Fragment>
      ))}
    </div>
  )
}
