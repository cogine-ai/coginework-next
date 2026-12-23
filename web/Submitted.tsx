import { targetLabel } from './i18n/labels.ts'
import { tr } from './i18n/conversation.ts'
import { Fragment } from 'react'
import { BookMarked, CornerDownRight, Paperclip, FileSearch } from 'lucide-react'
import { deliverables } from '../src/protocol/delivery.ts'
import type { Turn, Resource } from '../src/protocol/views.ts'
import { correctionsOf, turnFiles } from '../src/protocol/revisions.ts'
import { client } from './state/session.ts'
import { useDesk } from './context.ts'

const status = { received: '已收到', applied: '已交给模型', missed: '未赶上本轮' } as const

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
            ? (home.roots.find((r) => r.id === ref.rootId)?.name ?? tr('资料目录')) + ' / ' + ref.path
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
              title={tr('附件 {0} · {1} · {2}', number, label, ref.hash.slice(0, 8))}
            >
              {displayNumber && <span className="sent-number">{number}</span>}
              {ref.mime.startsWith('image/') ? (
                <img
                  src={client.asset(ref.id, true)}
                  alt={(isUpdate ? tr('改口图片 ') : '') + ref.name}
                />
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
          {tr('独立复核')}
        </span>
      )}
      {turn.required && (
        <span className="method-badge">
          <Paperclip />
          {targetLabel(turn.required)}
        </span>
      )}
      {turn.skill && (
        <span className="method-badge" title={turn.skill.version}>
          <BookMarked />
          {tr('{0} · 技能', turn.skill.name)}
        </span>
      )}
      {turn.method && (
        <span className="method-badge">
          <BookMarked />
          {tr('{0} · 第 {1} 版', turn.method.name, turn.method.revision)}
        </span>
      )}

      {(!!turn.preferences?.length || !!turn.guides?.length) && (
        <details className="goal-input">
          <summary>
            {tr(
              '本轮依据 · {0}',
              [
                turn.guides?.length && tr('{0} 份项目约定', turn.guides.length),
                turn.preferences?.length && tr('{0} 条限定偏好', turn.preferences.length),
              ]
                .filter(Boolean)
                .join(' · '),
            )}
          </summary>
          {turn.guides?.map(({ resource, project, limited }) => (
            <p key={resource.id}>
              {project} / {resource.name} · {resource.hash.slice(0, 10)}
              {limited ? tr(' · 仅提示位置') : ''}
            </p>
          ))}
          {turn.preferences?.map((p) => {
            const rule = home.agents
              .flatMap((a) => a.conditions ?? [])
              .find((c) => c.id === p.id && c.revision === p.revision)
            return (
              <p key={p.id}>
                {tr(
                  '{0} · 第 {1} 版{2}{3}',
                  p.scope === 'project'
                    ? tr('本项目')
                    : p.scope === 'task'
                      ? tr('本任务')
                      : tr('本助手'),
                  p.revision,
                  p.expires ? tr(' · 截至 {0}', p.expires) : '',
                  rule ? ' · ' + rule.preference : '',
                )}
              </p>
            )
          })}
        </details>
      )}
      {buttons(turn.files)}
      {turn.refreshOf ? (
        <details className="goal-input">
          <summary>{tr('按新资料重算 · {0}', turn.refreshOf.path)}</summary>
          <p className="plain">{turn.text}</p>
        </details>
      ) : turn.goal?.automatic ? (
        <details className="goal-input">
          <summary>{tr('推进目标 · 第 {0} 次', turn.goal.ordinal)}</summary>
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
                ' · ' + targetLabel(change.required)}
              {change.required === null &&
                change.text !== '取消指定交付文件' &&
                tr(' · 已取消文件要求')}
              {' · '}
              {tr(status[change.state])}
              {change.state === 'applied' && change.revision === turn.revision && (
                <>
                  {!!expected.length && <>{tr(' · 已核对更新 {0}/{1}', revised, expected.length)}</>}
                  {!!targets.length && (
                    <>
                      {tr(
                        ' · 已核对改稿 {0}/{1} · 原件已核对 {2}/{3}',
                        ready,
                        targets.length,
                        installed,
                        targets.length,
                      )}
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
