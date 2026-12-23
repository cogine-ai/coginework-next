import { useState } from 'react'
import { FileSearch, Clock3, RefreshCw, Pause, Play } from 'lucide-react'
import type { FollowUp } from '../src/protocol/views.ts'
import type { ActionOf } from '../src/protocol/commands.ts'
import { useDesk } from './context.ts'
import { Spinner } from './ui.tsx'

function Pending({ row }: { row: FollowUp }) {
  const { owner, act, item, modal, home, tool } = useDesk()
  const [confirm, set] = useState(false)
  const { id, state, server, target, proof, canQuery, revision } = row
  const busy = state === 'scheduled' || state === 'checking'
  const paused = state === 'paused'
  const ready = state === 'ready'
  const serverInfo = home.extensions.find((s) => s.id === server && s.source === 'mcp')
  const needToken = serverInfo?.temporary && !serverInfo.temporary.active
  const label = paused
    ? '已暂停等待'
    : busy
      ? '正在查原单'
      : ready
        ? row.effectId
          ? '待核对原操作'
          : '已查回原单'
        : row.reason === 'connection'
          ? '需要重新连接'
          : row.reason === 'receipt'
            ? '等待外部查验'
            : '等待服务恢复'
  const update = (operation: ActionOf<'followup.update'>['operation']) =>
    act({ kind: 'followup.update', taskId: item!.task.id, id, revision, operation })
  return (
    <section className="pending-lookup" aria-label={'续办 ' + target}>
      <div className="lookup-title">
        {busy ? <Spinner /> : <Clock3 />}
        <strong>{label}</strong>
        <span>
          {server} · {target}
        </span>
      </div>
      {!paused && !busy && <p>{row.message}</p>}
      {paused && <p>暂停期间不查单，恢复后只处理最新的通知。</p>}
      {proof && (
        <button className="quiet" onClick={() => tool({ type: 'resource', resource: proof })}>
          <FileSearch />
          {ready ? '查看查回记录' : '查看上次查回记录'}
        </button>
      )}
      {owner && !item?.task.archived ? (
        confirm ? (
          <>
            <p>
              {row.effectId
                ? '停止自动查单。已发出的操作不会撤销，仍保留手动核对入口。'
                : '结束等待并保留原查询记录，后续恢复事件不再触发查单。'}
            </p>
            <div className="actions">
              <button className="quiet" onClick={() => set(false)}>
                取消
              </button>
              <button className="secondary" onClick={() => update('dismiss')}>
                确认放弃等待
              </button>
            </div>
          </>
        ) : (
          <div className="actions">
            {!busy && !paused && (
              <>
                {ready && !row.effectId && (
                  <>
                    <button
                      className="primary"
                      disabled={!!item?.task.active}
                      onClick={() => update('continue')}
                    >
                      沿用原单继续
                    </button>
                    <button className="secondary" onClick={() => update('finish')}>
                      接受结果并结束
                    </button>
                  </>
                )}
                {canQuery && !needToken && serverInfo?.available && (
                  <button
                    className={ready ? 'quiet' : 'secondary'}
                    disabled={!!item?.task.active}
                    onClick={() => update('check')}
                  >
                    <RefreshCw />
                    {row.reason === 'connection' && !ready ? '重新连接并查原单' : '查回原单'}
                  </button>
                )}
                {(!canQuery ||
                  !serverInfo?.available ||
                  needToken ||
                  (row.reason === 'connection' && serverInfo?.temporary)) && (
                  <button className="secondary" onClick={() => modal('extensions', serverInfo?.id)}>
                    {needToken ? '恢复授权并查原单' : '查看连接设置'}
                  </button>
                )}
                {!canQuery && <small>原请求缺少可复用的只读条件，请打开原服务核对。</small>}
              </>
            )}
            {paused ? (
              <button className="secondary" onClick={() => update('resume')}>
                <Play />
                恢复等待
              </button>
            ) : (
              <button className="quiet" onClick={() => update('pause')}>
                <Pause />
                暂停等待
              </button>
            )}
            <button className="quiet" onClick={() => set(true)}>
              放弃等待
            </button>
          </div>
        )
      ) : (
        !owner && <p>请在主机上处理此待办。</p>
      )}
    </section>
  )
}

export function FollowUps({ effectId }: { effectId?: string }) {
  const { item, tool } = useDesk()
  const rows = item?.followUps ?? []
  const live = rows.filter(
    (r) => r.state !== 'done' && r.state !== 'dismissed' && r.effectId === effectId,
  )
  const closed = rows.filter((r) => r.state === 'done' || r.state === 'dismissed')
  return (
    <>
      {live.map((row) => (
        <Pending key={row.id} row={row} />
      ))}
      {!effectId && closed.length > 0 && (
        <details className="lookup-history">
          <summary>最近的续办记录 · {closed.length}</summary>
          {closed.map((row) => (
            <div key={row.id}>
              {row.target} · {row.message}
              {row.proof && (
                <button
                  className="quiet"
                  onClick={() => tool({ type: 'resource', resource: row.proof! })}
                >
                  查看原单
                </button>
              )}
            </div>
          ))}
        </details>
      )}
    </>
  )
}
