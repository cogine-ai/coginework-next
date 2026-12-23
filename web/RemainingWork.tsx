import { remainingDetail } from './i18n/receipts.ts'
import { tr } from './i18n/conversation.ts'
import { turnFiles } from '../src/protocol/revisions.ts'
import { useState } from 'react'
import { ArrowUpRight, FileSearch } from 'lucide-react'
import type { Turn } from '../src/protocol/views.ts'
import { EarlierOriginal } from './OriginalChanges.tsx'
import { client, message } from './state/session.ts'
import { useDesk } from './context.ts'

function ReopenSkill({ turn, old }: { turn: Turn; old: NonNullable<Turn['changedSkill']> }) {
  const { session, toast, act } = useDesk()
  const [busy, lock] = useState(false)
  const [next, confirm] = useState<{ name: string; version: string }>()
  async function reload() {
    if (busy) return
    lock(true)
    try {
      const view = await client.manageExtensions({ kind: 'reload' })
      session.refresh()
      const entry = view.entries.find((e) => e.id === old.id && e.source === 'skill' && e.available)
      if (!entry?.version) return toast(tr('技能不可用，请在扩展与工具中检查。'))
      confirm({ name: entry.name, version: entry.version })
    } catch (e) {
      toast(message(e))
    } finally {
      lock(false)
    }
  }
  return next ? (
    <div>
      <p>
        {next.name} · {old.version.slice(0, 10)} → {next.version.slice(0, 10)}
      </p>
      <button
        className="secondary"
        onClick={() =>
          act({
            kind: 'task.send',
            taskId: turn.taskId,
            continueFrom: turn.id,
            text: tr(
              '按刚确认的技能版本重新核对上次未完成的要求，只补未完成部分，不重复已提交的操作。',
            ),
            skill: { id: old.id, version: next.version },
            whenBusy: 'reject',
            files: turnFiles(turn),
            required: turn.required,
            review: turn.review ? true : undefined,
          })
        }
      >
        {tr('用此版本继续')}
      </button>
    </div>
  ) : (
    <button className="secondary" disabled={busy} onClick={() => void reload()}>
      {tr('重新加载并核对版本')}
    </button>
  )
}

function DeferredPage({
  turn,
  retry,
}: {
  turn: Turn
  retry: NonNullable<NonNullable<Turn['pageFailures']>[number]['retry']>
}) {
  const { session, toast } = useDesk()
  const [busy, lock] = useState(false)
  async function run() {
    if (busy) return
    lock(true)
    try {
      const result = await client.retryPage(turn.id, retry.id)
      session.refresh()
      toast(result.detail)
    } catch (e) {
      toast(message(e))
    } finally {
      lock(false)
    }
  }
  const { action } = retry
  return (
    <div>
      <p>
        {[action, ...(action.next ?? [])]
          .map((s) =>
            tr(
              '{0}「{1}」{2}{3}',
              s.fill === undefined ? tr('点按') : tr('填写'),
              s.target,
              s.expect ? ' → ' + s.expect : '',
              s.checked === undefined ? '' : s.checked ? tr(' → 勾选') : tr(' → 取消勾选'),
            ),
          )
          .join(tr('，'))}
        {action.reopen ? tr('，重开后再核对') : ''}
      </p>
      <button className="secondary" disabled={busy} onClick={() => void run()}>
        {busy ? tr('正在试用…') : tr('在副本上试用')}
      </button>
      <small>{tr('　不改变你的进度')}</small>
    </div>
  )
}

export function RemainingWork({ turn }: { turn: Turn }) {
  const { act, item, tool, canEdit, owner } = useDesk()
  const [remove, setRemove] = useState<string>()
  const missing =
    turn.outcome?.remaining.filter(
      (r) =>
        r.kind !== 'action' &&
        !(r.kind === 'program' && r.reference) &&
        r.kind !== 'followup' &&
        !(
          r.kind === 'edit' &&
          r.reference &&
          (turn.originals?.some((o) => o.artifactId && o.source?.id === r.reference) ||
            turn.reversal?.members.some((m) => m.sourceId === r.reference))
        ),
    ) ?? []
  const cancelled = turn.blocked?.filter((b) => b.dismissed) ?? []
  if (!missing.length && !cancelled.length) return null
  const continued = item?.turns.some((next) => next.continueFrom === turn.id)
  const latest =
    item &&
    !item.task.active &&
    !item.task.archived &&
    item.task.parent?.mode !== 'delegate' &&
    item.turns.at(-1)?.id === turn.id
  const deferred =
    latest && canEdit
      ? turn.pageFailures?.flatMap((p) =>
          p.retry &&
          item?.artifacts.some((f) => f.id === p.artifactId && f.version === p.retry?.version)
            ? [p.retry]
            : [],
        )
      : []
  const resume =
    latest &&
    canEdit &&
    turn.status === 'done' &&
    !item.task.paused &&
    !turn.windowLabel &&
    missing.some(
      (r) =>
        r.kind !== 'goal' &&
        r.kind !== 'program' &&
        (!r.turnId ||
          r.kind === 'output' ||
          (r.kind === 'edit' &&
            !turn.outcome?.originals?.some((o) => o.sourceId === r.reference && o.artifactId))),
    )
  return (
    <section className="remaining-work" aria-label={tr('未完成事项')}>
      {!!missing.length && (
        <strong>
          {continued
            ? tr('当时的待办 · 已有后续')
            : turn.outcome?.state === 'review'
              ? tr('目标待你确认')
              : tr('还有待办')}
        </strong>
      )}
      {missing.map((r, index) => {
        const source =
          r.kind === 'search' &&
          (turn.steps.find((s) => s.reading?.resource.id === r.reference)?.reading?.resource ??
            item?.resources.find((file) => file.id === r.reference))
        const id = r.reference
        return (
          <div key={id ?? index} id={'remaining-' + turn.id + '-' + (id ?? index)} tabIndex={-1}>
            <p>{remainingDetail(r)}</p>
            {latest &&
              r.kind === 'edit' &&
              r.turnId &&
              id &&
              turn.outcome?.originals?.some((o) => o.sourceId === r.reference && o.artifactId) && (
                <EarlierOriginal task={turn.taskId} origin={r.turnId} source={id} />
              )}
            {source && (
              <button className="quiet" onClick={() => tool({ type: 'resource', resource: source })}>
                <FileSearch />
                {tr('查看原件')}
              </button>
            )}
            {id &&
              latest &&
              canEdit &&
              (r.kind === 'check' || (owner && (r.kind === 'edit' || r.kind === 'output'))) &&
              (remove === id ? (
                <div className="actions">
                  <button className="quiet" onClick={() => setRemove(undefined)}>
                    {tr('保留待办')}
                  </button>
                  <button
                    className="secondary"
                    onClick={() => {
                      act(
                        {
                          kind: r.kind === 'check' ? 'check.dismiss' : 'target.dismiss',
                          turnId: r.turnId ?? turn.id,
                          taskId: turn.taskId,
                          reference: id,
                        },
                        r.kind === 'check' ? tr('已取消这条未发项') : tr('已取消这项工作'),
                      )
                      setRemove(undefined)
                    }}
                  >
                    {tr('确认取消此项')}
                  </button>
                </div>
              ) : (
                <button className="quiet" onClick={() => setRemove(id)}>
                  {tr('不再办理此项')}
                </button>
              ))}
          </div>
        )
      })}
      {cancelled.map((c) => (
        <small key={c.fingerprint}>{tr('已取消 · {0}', c.detail)}</small>
      ))}
      {resume && turn.changedSkill && owner && <ReopenSkill turn={turn} old={turn.changedSkill} />}
      {deferred?.map((retry) => (
        <DeferredPage key={retry.id} turn={turn} retry={retry} />
      ))}
      {resume && !turn.changedSkill && (!deferred?.length || missing.length > deferred.length) && (
        <button
          className="secondary"
          onClick={() =>
            act({
              kind: 'task.send',
              taskId: turn.taskId,
              continueFrom: turn.id,
              text: tr('继续完成未办项，保留已有成果，已提交的操作只核对不重投。'),
              whenBusy: 'reject',
              review: turn.review ? true : undefined,
            })
          }
        >
          <ArrowUpRight />
          {tr('继续未完成项')}
        </button>
      )}
    </section>
  )
}
