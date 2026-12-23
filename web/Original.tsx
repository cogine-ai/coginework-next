import { useEffect, useState } from 'react'
import { ArrowLeft, GitFork } from 'lucide-react'
import type { TaskHit } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'
import { correctionsOf } from '../src/protocol/revisions.ts'
import { useDesk } from './context.ts'
import { Spinner, shortTime } from './ui.tsx'

export function Original({ hit, back }: { hit: TaskHit; back: () => void }) {
  const { nav, send, canEdit } = useDesk()
  const [data, source] = useState<Awaited<ReturnType<typeof client.original>>>()
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    const ac = new AbortController()
    void client
      .original(hit.id, hit.match!.id, ac.signal)
      .then((value) => {
        if (!ac.signal.aborted) source(value)
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [hit])
  const turn = data?.turn
  async function fork() {
    if (!turn || busy) return
    wait(true)
    try {
      const receipt = await send({
        kind: 'task.branch',
        mode: 'fork',
        taskId: hit.id,
        fromTurn: turn.id,
      })
      nav(receipt.taskId, hit.agentId)
    } catch (e) {
      warn(message(e))
      wait(false)
    }
  }
  return (
    <>
      <button className="quiet" onClick={back}>
        <ArrowLeft /> 返回搜索结果
      </button>
      <strong>{hit.title}</strong>
      {data && turn ? (
        <section className="search-origin">
          <small className="muted">{shortTime(turn.created)} · 你的原话</small>
          <p className="plain">{turn.text}</p>
          {data.resources.map((r) => (
            <a key={r.id} href={client.asset(r.id)} download={r.name} className="secondary">
              {r.name}
            </a>
          ))}
          {correctionsOf(turn).map((c) => (
            <p key={c.revision} className="plain">
              这轮的更正 · {c.text}
            </p>
          ))}
          {turn.reply && (
            <>
              <small className="muted">助手答复</small>
              <p className="plain">{turn.reply}</p>
            </>
          )}
          {data.artifacts.map((a) => (
            <button
              className="secondary"
              key={a.id}
              onClick={() => {
                nav(hit.id, hit.agentId, { type: 'artifact', id: a.id, version: a.version })
              }}
            >
              {a.name}
            </button>
          ))}
        </section>
      ) : (
        !error && <Spinner />
      )}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        {canEdit && turn?.status === 'done' && !hit.archived && (
          <button className="secondary" disabled={busy} onClick={() => void fork()}>
            <GitFork />
            从这轮分叉
          </button>
        )}
        <button className="primary" onClick={() => nav(hit.id, hit.agentId)}>
          打开任务
        </button>
      </div>
    </>
  )
}
