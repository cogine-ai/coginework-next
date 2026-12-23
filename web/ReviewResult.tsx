import { tr } from './i18n/conversation.ts'
import { ArrowUpRight, FileSearch, CircleCheck, TriangleAlert } from 'lucide-react'
import { randomId } from '../src/protocol/envelope.ts'
import { querySize } from '../src/protocol/material.ts'
import type { Review, Turn, Resource } from '../src/protocol/views.ts'
import { useDesk } from './context.ts'
import { Spinner } from './ui.tsx'

export function ReviewResult({
  turn,
  resources,
}: {
  turn: Turn
  resources: ReadonlyMap<string, Resource>
}) {
  const { tool, act, item, canEdit } = useDesk()
  const review = turn.review
  if (!review || review.status === 'requested') return null
  if (review.status === 'checking')
    return (
      <span className="doing" role="status">
        <Spinner />
        {turn.amendment
          ? tr('已按反例修订，正在复核第 {0} 版…', turn.amendment.to)
          : tr('正在独立核对原件…')}
      </span>
    )
  const { status, items, reason } = review
  const retry =
    items?.some((x) => x.status !== 'passed') &&
    canEdit &&
    turn.finished &&
    !turn.legacy &&
    item?.turns.at(-1)?.id === turn.id &&
    !item.task.active &&
    !item.task.archived &&
    !item.task.paused &&
    item.task.parent?.mode !== 'delegate'
  const heading = {
    passed: tr('复核通过'),
    contradiction: tr('复核发现反例'),
    inconclusive: tr('复核依据不足'),
  }[status]
  return (
    <section className="review-result" data-status={status} aria-label={heading}>
      <strong>
        {status === 'passed' ? (
          <CircleCheck />
        ) : status === 'contradiction' ? (
          <TriangleAlert />
        ) : (
          <FileSearch />
        )}
        {heading}
      </strong>
      {turn.amendment && (
        <details>
          <summary>
            {tr('根据反例修订了第 {0} 版，已另存第 {1} 版', turn.amendment.from, turn.amendment.to)}
          </summary>
          <p>{turn.amendment.issue.reason}</p>
          {turn.amendment.issue.evidence && (
            <p>
              {turn.amendment.issue.evidence.name} · {turn.amendment.issue.evidence.quote}
            </p>
          )}
        </details>
      )}
      {items?.length ? (
        <>
          <span>{reason}</span>
          <ol className="review-items" aria-label={tr('逐项复核')}>
            {items.map((row, i) => (
              <li key={i} data-status={row.status}>
                <strong>
                  <span>
                    {i + 1}. {row.question}
                  </span>
                  <small>
                    {row.status === 'passed'
                      ? tr('通过')
                      : row.status === 'contradiction'
                        ? tr('有冲突')
                        : tr('待查证')}
                  </small>
                </strong>
                <Finding turn={turn} resources={resources} row={row} />
              </li>
            ))}
          </ol>
          {retry && (
            <button
              className="quiet"
              onClick={() => act({ kind: 'review.retry', taskId: turn.taskId, turnId: turn.id })}
            >
              <FileSearch />
              {tr('补查未通过项')}
            </button>
          )}
        </>
      ) : (
        <Finding row={review} turn={turn} resources={resources} />
      )}
      {review.coverage && (
        <details className="review-sources">
          <summary>
            {tr(
              '复核范围 · {0} 轮 · {1} 份原件{2}{3}{4}{5}',
              review.coverage.requirements.length,
              review.coverage.sources.length,
              review.coverage.decisions ? tr(' · {0} 项用户答复', review.coverage.decisions) : '',
              review.coverage.notes ? tr(' · {0} 条批注', review.coverage.notes) : '',
              review.coverage.limited ? tr(' · 部分覆盖') : '',
              review.coverage.omitted ? tr(' · 另有 {0} 份未纳入', review.coverage.omitted) : '',
            )}
          </summary>
          {review.coverage.sources.map((row) => {
            const ref = resources.get(row.resourceId)
            return (
              <button
                key={row.resourceId}
                className="quiet"
                disabled={!ref}
                onClick={() => ref && tool({ type: 'resource', resource: ref, focusId: randomId() })}
              >
                <FileSearch />
                <span className="ellipsis">{row.name}</span>
                <small>{row.hash.slice(0, 8)}</small>
              </button>
            )
          })}
          {!!review.coverage.superseded.length && (
            <small>{tr('已排除 {0} 份过期原件', review.coverage.superseded.length)}</small>
          )}
        </details>
      )}
    </section>
  )
}

function Finding({
  turn,
  resources,
  row,
}: {
  turn: Turn
  resources: ReadonlyMap<string, Resource>
  row: Pick<Review, 'claim' | 'evidence' | 'reason'>
}) {
  const { tool } = useDesk()
  const { claim, reason, evidence } = row
  const source =
    evidence &&
    (resources.get(evidence.resourceId) ??
      turn.steps.find((s) => s.reading?.resource.id === evidence.resourceId)?.reading?.resource ??
      turn.sources?.find((s) => s.resource.id === evidence.resourceId)?.resource)
  return (
    <>
      {claim && <span>{tr('初稿写道「{0}」', claim)}</span>}
      <span>{reason}</span>
      {evidence && <blockquote>{evidence.quote}</blockquote>}
      {evidence && !source && <small>{evidence.name}</small>}
      {evidence && source && (
        <button
          className="quiet"
          aria-label={tr('核对原件 {0}', evidence.name)}
          onClick={() => {
            const table = /\.(csv|tsv|xlsx)$/i.test(source.name)
            const query = evidence.quote.slice(0, querySize).replace(/[\uD800-\uDBFF]$/, '')
            tool({
              type: 'resource',
              resource: source,
              point: table ? undefined : { offset: evidence.offset, query },
              focusId: randomId(),
            })
          }}
        >
          <FileSearch />
          <span className="ellipsis">{evidence.name}</span>
          <ArrowUpRight />
        </button>
      )}
    </>
  )
}
