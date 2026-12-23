import { requestLabel, activityDetail, activityTargets } from '../i18n/receipts.ts'
import { assistantName } from '../i18n/labels.ts'
import { tr } from '../i18n/dialogs.ts'
import { useEffect, useState } from 'react'
import { ArrowRight, MessageCircleQuestion, FileCheck2, CirclePause, LoaderCircle } from 'lucide-react'
import { activityPageSize, type ActivityPage, type ActiveTask } from '../../src/protocol/activity.ts'
import { useDesk } from '../context.ts'
import { client, message } from '../state/session.ts'
import { Avatar, shortTime, Spinner } from '../ui.tsx'
import { Page } from './Page.tsx'
import '../styles/activity.css'

const states = {
  running: ['执行中', LoaderCircle],
  question: ['等待回复', MessageCircleQuestion],
  permission: ['等待确认', FileCheck2],
  pending: ['外部排队', CirclePause],
  reconcile: ['核对结果', FileCheck2],
  queue: ['队列暂停', CirclePause],
  review: ['检查目标', FileCheck2],
  partial: ['还有待办', CirclePause],
} as const

function Entry({ item }: { item: ActiveTask }) {
  const { home, nav, selected } = useDesk()
  const agent = home.agents.find((a) => a.id === item.agentId)
  const [label, Icon] = states[item.kind]
  const detail = activityDetail(item)
  const targets = activityTargets(item)
  return (
    <button className="work-entry" onClick={() => nav(item.taskId, item.agentId)}>
      <span className="work-summary">
        <span className="work-person">
          {agent && (
            <>
              <Avatar agent={agent} />
              <span className="ellipsis">{assistantName(agent)}</span>
            </>
          )}
          {selected === item.taskId && <small>{tr('当前任务')}</small>}
          <time>{shortTime(item.updated)}</time>
        </span>
        <strong className="ellipsis">{item.title}</strong>
        {detail && detail !== item.title && <span className="work-detail">{detail}</span>}
        {!!targets?.length && <span className="work-detail">{targets.join(' · ')}</span>}
        {item.nextAction && (
          <small>
            {item.nextAction === 'host'
              ? home.access === 'owner'
                ? tr('查看差异并决定是否应用')
                : tr('可对比改稿，写回在主机确认')
              : home.access === 'view'
                ? tr('请在主机或控制端继续')
                : tr('可在这里继续未完成项')}
          </small>
        )}
      </span>
      <span className="work-state" data-state={item.kind}>
        <Icon />
        {item.requestId && home.access !== 'owner' ? requestLabel(home, item) : tr(label)}
      </span>
      <ArrowRight />
    </button>
  )
}

export default function Activity() {
  const { home, canEdit } = useDesk()
  const [offset, move] = useState(0)
  const [extra, show] = useState<ActivityPage>()
  const [error, warn] = useState('')
  const [retry, attempt] = useState(0)
  const current = offset ? (extra?.offset === offset ? extra : undefined) : home.activity
  useEffect(() => {
    warn('')
    if (!offset) return
    const ac = new AbortController()
    void client
      .activity(offset, ac.signal)
      .then((page) => {
        if (ac.signal.aborted) return
        if (page.offset !== offset) move(page.offset)
        else show(page)
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [offset, home.cursor, retry])
  return (
    <Page title={tr('进行中的工作')}>
      {error ? (
        <div className="error" role="alert">
          {error}
          <button className="quiet" onClick={() => attempt(retry + 1)}>
            {tr('重试')}
          </button>
        </div>
      ) : !current ? (
        <Spinner />
      ) : !current.total ? (
        <p className="muted">{tr('当前没有进行中或待处理的工作。')}</p>
      ) : (
        <>
          <div className="work-counts">
            <strong>{tr('{0} 项待处理', current.needsInput)}</strong>
            {tr(' · {0} 项执行中', current.total - current.needsInput)}
            {!canEdit && <span>{tr(' · 仅查看')}</span>}
          </div>
          <div className="work-list">
            {current.rows.map((entry) => (
              <Entry item={entry} key={entry.taskId} />
            ))}
          </div>
          {(offset > 0 || current.rows.length < current.total) && (
            <div className="actions">
              <button
                className="quiet"
                disabled={!offset}
                onClick={() => move(Math.max(0, offset - activityPageSize))}
              >
                {tr('上一页')}
              </button>
              <small>
                {offset + 1} – {offset + current.rows.length} / {current.total}
              </small>
              <button
                className="quiet"
                disabled={offset + current.rows.length >= current.total}
                onClick={() => move(offset + current.rows.length)}
              >
                {tr('下一页')}
              </button>
            </div>
          )}
        </>
      )}
    </Page>
  )
}
