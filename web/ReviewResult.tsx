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
          ? '已按反例修订，正在复核第 ' + turn.amendment.to + ' 版…'
          : '正在独立核对原件…'}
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
    passed: '复核通过',
    contradiction: '复核发现反例',
    inconclusive: '复核依据不足',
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
            根据反例修订了第 {turn.amendment.from} 版，已另存第 {turn.amendment.to} 版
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
          <ol className="review-items" aria-label="逐项复核">
            {items.map((row, i) => (
              <li key={i} data-status={row.status}>
                <strong>
                  <span>
                    {i + 1}. {row.question}
                  </span>
                  <small>
                    {row.status === 'passed'
                      ? '通过'
                      : row.status === 'contradiction'
                        ? '有冲突'
                        : '待查证'}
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
              补查未通过项
            </button>
          )}
        </>
      ) : (
        <Finding row={review} turn={turn} resources={resources} />
      )}
      {review.coverage && (
        <details className="review-sources">
          <summary>
            复核范围 · {review.coverage.requirements.length} 轮 · {review.coverage.sources.length}{' '}
            份原件{review.coverage.decisions ? ' · ' + review.coverage.decisions + ' 项用户答复' : ''}
            {review.coverage.notes ? ' · ' + review.coverage.notes + ' 条批注' : ''}
            {review.coverage.limited ? ' · 部分覆盖' : ''}
            {review.coverage.omitted ? ' · 另有 ' + review.coverage.omitted + ' 份未纳入' : ''}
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
            <small>已排除 {review.coverage.superseded.length} 份过期原件</small>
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
      {claim && <span>初稿写道「{claim}」</span>}
      <span>{reason}</span>
      {evidence && <blockquote>{evidence.quote}</blockquote>}
      {evidence && !source && <small>{evidence.name}</small>}
      {evidence && source && (
        <button
          className="quiet"
          aria-label={'核对原件 ' + evidence.name}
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
