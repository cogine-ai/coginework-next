import { language } from './i18n/language.ts'
import { englishOriginalProblem } from '../src/protocol/text-file.ts'
import { tr } from './i18n/files.ts'
import { createTwoFilesPatch } from 'diff'
import { useLayoutEffect, useRef, useState } from 'react'
import { FileCheck2, FileDiff, Undo2 } from 'lucide-react'
import type { Artifact, OriginalPreview, OriginalTarget, Turn } from '../src/protocol/views.ts'
import { useDesk } from './context.ts'
import { PatchView } from './GitReview.tsx'
import { RemoteError } from '../src/protocol/client.ts'
import { client, message } from './state/session.ts'

function Original({ target, turn, files }: { target: OriginalTarget; turn: Turn; files?: Artifact[] }) {
  const { item, owner, home, send, toast, act } = useDesk()
  const [preview, inspect] = useState<OriginalPreview>()
  const [busy, setBusy] = useState(false)
  const [error, warn] = useState('')
  const [code, reason] = useState<string>()
  const [copy, accept] = useState(false)
  const [comparison, display] = useState<{ version: number; patch: string }>()
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!preview && !comparison && !copy && !error) return
    const section = panel.current
    if (!section) return
    const frame = requestAnimationFrame(() => {
      const parent = section.closest('.thread-scroll')
      if (!parent) return
      const rect = section.getBoundingClientRect(),
        bounds = parent.getBoundingClientRect()
      if (rect.bottom > bounds.bottom && rect.top < bounds.bottom && rect.bottom > bounds.top)
        section.scrollIntoView({ block: rect.height < bounds.height ? 'center' : 'start' })
    })
    return () => cancelAnimationFrame(frame)
  }, [preview, comparison, copy, error])
  const { source, stage, publication } = target
  const file =
    item?.artifacts.find((a) => a.id === target.artifactId) ??
    files?.find((a) => a.id === target.artifactId)
  if (!source || !file) return null
  const { taskId, id: turnId } = turn
  const sourceId = source.id
  const undo = stage === 'applied'
  const historical = undo && !target.installed
  const root = home.roots.find((r) => r.id === source.rootId)
  const inputs = file.editions.at(-1)?.inputs
  const needsRefresh =
    stage === 'draft' &&
    ['source_changed', 'conflict', 'changed_file', 'no_changes'].includes(
      code ?? publication?.code ?? '',
    )
  const writing = publication?.state === 'writing'
  const enabled = owner && !item?.task.active && !item?.task.archived && !busy && !writing
  async function perform(fn: () => Promise<void>) {
    setBusy(true)
    warn('')
    reason(undefined)
    try {
      await fn()
    } catch (e) {
      reason(e instanceof RemoteError ? e.code : undefined)
      warn(message(e))
      inspect(undefined)
    } finally {
      setBusy(false)
    }
  }
  function review() {
    accept(false)
    void perform(async () => inspect(await client.previewOriginal(taskId, turnId, sourceId)))
  }
  function compare() {
    if (!source || !file) return
    const edit = file.editions.at(-1)!
    void perform(async () => {
      // Only compare snapshots already available in the shared task. No
      // current disk read, write token or host approval is exposed here.
      const [before, after] = await Promise.all([
        client.preview(source.id),
        client.preview(edit.resource.id),
      ])
      if (
        before.kind !== 'text' ||
        after.kind !== 'text' ||
        before.text.length < before.count ||
        after.text.length < after.count
      )
        throw Error(tr('文件较长，请在主机查看完整差异。'))
      const normalize = (v: string) =>
        v
          .replace(/^\uFEFF/, '')
          .replace(/\r\n/g, '\n')
          .replace(/\n$/, '')
      const patch = createTwoFilesPatch(
        source.name,
        source.name,
        normalize(before.text) + '\n',
        normalize(after.text) + '\n',
        tr('读取时'),
        tr('改稿'),
        { context: 3, timeout: 75, maxEditLength: 3000 },
      )
      if (!patch || patch.length > 140000) throw Error(tr('改动较多，请在主机查看完整差异。'))
      display({ patch, version: edit.version })
    })
  }
  function commit(change: OriginalPreview) {
    void perform(async () => {
      const receipt = await send({
        kind: 'original.commit',
        taskId,
        turnId,
        sourceId,
        preview: change.token,
      })
      inspect(undefined)
      const result = await client.publication(receipt.publicationId!)
      if (result.current !== 'matching' || !['same', 'saved'].includes(result.record.state)) {
        reason(result.record.code)
        warn(result.record.message ?? tr('原件已变化，请再次核对。'))
      } else toast(change.operation === 'apply' ? tr('已在原路径读回新内容') : tr('已恢复原件并读回'))
    })
  }
  const title = target.supersededBy
    ? tr('历史记录 · 已有后续处理')
    : writing
      ? tr('正在核对原件')
      : stage === 'cancelled'
        ? tr('已取消写回')
        : undo
          ? tr('已应用并读回')
          : stage === 'matched'
            ? tr('已核对 · 原件内容一致')
            : stage === 'accepted'
              ? tr('已接受副本')
              : stage === 'undone'
                ? tr('已撤销写回')
                : target.allowCopy
                  ? tr('已交改稿，原件未改')
                  : target.unavailable
                    ? tr('原件未动 · 副本待确认')
                    : tr('原件待应用')
  return (
    <section
      ref={panel}
      tabIndex={-1}
      id={'original-' + turn.id + '-' + sourceId}
      aria-label={tr('原件变更 {0}', source.name)}
      className="original-change"
    >
      <div className="original-title">
        {undo ? <FileCheck2 /> : <FileDiff />}
        <strong>{title}</strong>
        <small>
          {root?.name ?? tr('原目录未连接')} / {source.path}
        </small>
      </div>
      {target.unavailable && stage === 'draft' && (
        <p>
          {tr(
            '{0}原件未动。',
            language() === 'en' ? englishOriginalProblem(target.unavailable) : target.unavailable,
          )}
        </p>
      )}
      {inputs?.length ? (
        <details className="draft-inputs">
          <summary>
            {tr(
              '{0} 份依据 · {1}',
              inputs.length,
              inputs.some((i) => i.policy === 'current') ? tr('应用前复查') : tr('使用固定版本'),
            )}
          </summary>
          {inputs.map((f) => (
            <small key={f.resourceId}>
              {f.name} · {f.hash.slice(0, 10)} ·{' '}
              {f.policy === 'current' ? tr('目录') : f.policy === 'history' ? tr('历史版') : tr('快照')}{' '}
              {f.keys?.join(tr('、'))}
            </small>
          ))}
        </details>
      ) : null}
      {needsRefresh && !target.supersededBy && owner && (
        <button
          className="secondary"
          disabled={!enabled}
          onClick={() =>
            act({ kind: 'original.refresh', taskId, turnId, sourceId, version: file.version })
          }
        >
          {tr('按新资料重算这份改稿')}
        </button>
      )}
      {publication?.message && !preview && !error && <small>{publication.message}</small>}
      {error && !target.supersededBy && <p role="alert">{error}</p>}
      {historical && <small>{tr('这是恢复前的写回记录。请在当时的主机上查看撤销差异。')}</small>}
      {!historical &&
        !target.supersededBy &&
        stage !== 'cancelled' &&
        stage !== 'accepted' &&
        stage !== 'matched' &&
        !writing &&
        (!owner ? (
          <>
            <small>
              {target.unavailable
                ? tr('请在主机上核对副本。')
                : undo
                  ? tr('已由主机写回，可在主机查看撤销差异。')
                  : tr('仅主机可以复查当前原件并写回。')}
            </small>
            {!undo &&
              (comparison?.version === file.version ? (
                <>
                  <small>
                    {tr('读取时的原件与第 {0} 版改稿 · 未读取当前磁盘', comparison.version)}
                  </small>
                  {comparison.patch.includes('\n@@') ? (
                    <PatchView documentView text={comparison.patch} />
                  ) : (
                    <small>{tr('两份快照正文一致。')}</small>
                  )}
                  <button className="quiet" onClick={() => display(undefined)}>
                    {tr('收起对比')}
                  </button>
                </>
              ) : (
                <button className="secondary" disabled={busy} onClick={() => compare()}>
                  {tr('对比原件快照与改稿')}
                </button>
              ))}
          </>
        ) : (
          <>
            {preview && (
              <>
                <small title={preview.before + ' → ' + preview.after}>
                  {tr(
                    '第 {0} 版{1}{2}',
                    preview.version,
                    preview.before !== preview.after ? tr(' · − 删除，+ 新增') : '',
                    preview.before === preview.after
                      ? tr(' · 当前内容已一致，只需核对')
                      : preview.merged
                        ? tr(' · 已保留其他位置的新改动')
                        : '',
                  )}
                </small>
                {preview.indexEntry && <small>{tr('仅改工作区，保留 Git 暂存内容。')}</small>}
                {preview.before !== preview.after && <PatchView documentView text={preview.patch} />}
              </>
            )}
            {copy && (
              <small>{tr('保留工作台第 {0} 版作为成果，不再要求修改原文件。', file.version)}</small>
            )}
            <div className="actions">
              {preview || copy ? (
                <>
                  <button
                    disabled={!enabled}
                    className="quiet"
                    onClick={() => {
                      inspect(undefined)
                      accept(false)
                    }}
                  >
                    {tr('取消')}
                  </button>
                  {preview ? (
                    <button disabled={!enabled} className="primary" onClick={() => commit(preview)}>
                      {preview.operation === 'undo' ? tr('确认撤销写回') : tr('确认应用到原件')}
                    </button>
                  ) : (
                    <button
                      disabled={!enabled}
                      className="secondary"
                      onClick={() =>
                        void perform(async () => {
                          await send({
                            kind: 'original.accept',
                            turnId,
                            taskId,
                            sourceId,
                            version: file.version,
                          })
                          accept(false)
                        })
                      }
                    >
                      {tr('确认只收副本')}
                    </button>
                  )}
                </>
              ) : (
                <>
                  {!target.unavailable && (
                    <>
                      {!root && <small>{tr('重新关联原目录后，可审阅原件变更。')}</small>}
                      <button disabled={!enabled || !root} className="secondary" onClick={review}>
                        {undo ? (
                          <>
                            <Undo2 />
                            {tr('查看撤销差异')}
                          </>
                        ) : (
                          tr('审阅改动')
                        )}
                      </button>
                    </>
                  )}
                  {!undo && !target.allowCopy && (
                    <button className="quiet" disabled={!enabled} onClick={() => accept(true)}>
                      {tr('改为只收副本')}
                    </button>
                  )}
                </>
              )}
            </div>
          </>
        ))}
    </section>
  )
}
type Entry = { sourceId: string; path: string }
type Inspected = Entry & { preview?: OriginalPreview; error?: string }

function OriginalGroup({
  turn,
  entries,
  installed = false,
}: {
  turn: Turn
  entries: Entry[]
  installed?: boolean
}) {
  const [omit, skip] = useState<string[]>([])
  const { item, owner, send, toast } = useDesk()
  const [results, setResults] = useState<Inspected[]>([])
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const { taskId } = turn
  const turnId = turn.reversal?.turnId ?? turn.id
  const undo = installed || !!turn.reversal
  const operation = undo ? 'undo' : 'apply'
  const count = entries.length
  const enabled = owner && !busy && !item?.task.active && !item?.task.archived
  async function inspect() {
    wait(true)
    warn('')
    try {
      skip([])
      setResults(
        await Promise.all(
          entries.map(async (entry) => {
            try {
              const preview = await client.previewOriginal(taskId, turnId, entry.sourceId)
              if (preview.operation !== operation) throw Error(tr('此项已发生变化，请刷新后再核对。'))
              return { ...entry, preview }
            } catch (e) {
              return { ...entry, error: message(e) }
            }
          }),
        ),
      )
    } finally {
      wait(false)
    }
  }
  async function submit(only?: Inspected) {
    const selected = only ? [only] : results.filter((r) => !omit.includes(r.sourceId))
    if (!selected.length || !enabled || results.length !== count || selected.some((r) => !r.preview))
      return
    wait(true)
    warn('')
    try {
      const members = selected.map((r) => ({ sourceId: r.sourceId, preview: r.preview!.token }))
      const receipt = await send(
        members.length === 1
          ? { kind: 'original.commit', taskId, turnId, ...members[0]! }
          : { kind: 'original.commitGroup', taskId, turnId, operation, members },
      )
      const after = await Promise.all(
        (receipt.publicationIds ?? [receipt.publicationId!]).map((id) => client.publication(id)),
      )
      const errors = after.filter(
        (f) => f.current !== 'matching' || !['saved', 'same'].includes(f.record.state),
      )
      if (errors.length) {
        const problem = errors
          .map((f) => f.record.path + ' · ' + (f.record.message ?? tr('未能读回，请重新核对。')))
          .join('\n')
        warn(problem)
        toast(tr('有原件需要重新核对。'))
      } else toast(tr('已{0}并读回 {1} 份原件', undo ? tr('撤销') : tr('应用'), members.length))
    } catch (e) {
      warn(message(e))
    } finally {
      setResults([])
      wait(false)
    }
  }
  const conflict = results.some((r) => r.error && !omit.includes(r.sourceId))
  const total = count - omit.length
  return (
    <section
      tabIndex={-1}
      id={'original-group-' + turn.id}
      aria-label={undo ? tr('撤销原件改动') : tr('一起应用改稿')}
      className="original-change"
    >
      <div className="original-title">
        {undo ? <Undo2 /> : <FileDiff />}
        <strong>{tr('{0} · {1} 份原件', undo ? tr('撤销写回') : tr('一起应用'), count)}</strong>
      </div>
      {!owner && <small>{tr('请在主机上核对差异并确认。')}</small>}
      {error && <p role="alert">{error}</p>}
      {(results.length ? results : entries).map((entry, i) => {
        const { error, preview } = results[i] ?? {}
        return (
          <div key={entry.sourceId}>
            {preview && owner && count > 1 ? (
              <label>
                <input
                  type="checkbox"
                  aria-label={(undo ? tr('撤销 ') : tr('应用 ')) + entry.path}
                  checked={!omit.includes(entry.sourceId)}
                  disabled={!enabled}
                  onChange={(e) =>
                    skip(
                      e.currentTarget.checked
                        ? omit.filter((id) => id !== entry.sourceId)
                        : [...omit, entry.sourceId],
                    )
                  }
                />
                <strong>{entry.path}</strong>
              </label>
            ) : (
              <strong>{entry.path}</strong>
            )}
            {preview?.indexEntry && <small>{tr(' · 保留 Git 暂存内容')}</small>}
            {error && <p role="alert">{error}</p>}
            {preview &&
              (preview.before === preview.after ? (
                <small>{tr('当前内容已一致，只需核对')}</small>
              ) : (
                <>
                  {preview.merged && <small>{tr(' · 已保留其他位置的新改动')}</small>}
                  <PatchView documentView text={preview.patch} />
                </>
              ))}
            {owner && conflict && error && !omit.includes(entry.sourceId) && (
              <button
                className="quiet"
                disabled={!enabled}
                onClick={() => skip([...omit, entry.sourceId])}
              >
                {tr('这次跳过')}
              </button>
            )}
            {owner && undo && conflict && preview && !omit.includes(entry.sourceId) && (
              <button className="secondary" disabled={!enabled} onClick={() => void submit(results[i])}>
                {tr('只确认撤销「{0}」', entry.path)}
              </button>
            )}
          </div>
        )
      })}
      {conflict && <small>{tr('已停下整组操作，原件未动。请先处理有冲突的部分，或逐份核对。')}</small>}
      {owner && (
        <div className="actions">
          {!!results.length && (
            <button
              className="quiet"
              disabled={busy}
              onClick={() => {
                setResults([])
                warn('')
              }}
            >
              {tr('取消')}
            </button>
          )}
          {results.length && !conflict ? (
            <button className="primary" disabled={!enabled || !total} onClick={() => void submit()}>
              {undo ? tr('确认撤销 {0} 份写回', total) : tr('确认应用 {0} 份原件', total)}
            </button>
          ) : (
            <button className="secondary" disabled={!enabled} onClick={() => void inspect()}>
              {undo ? tr('核对 {0} 份撤销差异', count) : tr('核对 {0} 份原件', count)}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

export function appliedFiles(turn: Turn) {
  if (turn.status !== 'done' || turn.legacy) return []
  return (turn.originals ?? []).flatMap((o) =>
    o.stage === 'applied' &&
    o.installed &&
    o.source?.path &&
    o.artifactId &&
    !o.supersededBy &&
    !o.unavailable &&
    o.publication?.state !== 'writing'
      ? [{ sourceId: o.source.id, path: o.source.path }]
      : [],
  )
}

export function WrittenChanges({ turn, entries }: { turn: Turn; entries: Entry[] }) {
  if (!entries.length || entries.length > 32) return null
  return (
    <OriginalGroup
      key={turn.id + entries.map((o) => o.sourceId).join('/')}
      turn={turn}
      entries={entries}
      installed
    />
  )
}

export function OriginalChanges({ turn, files }: { turn: Turn; files?: Artifact[] }) {
  if (turn.status !== 'done') return null
  const entries = turn.reversal
    ? turn.reversal.members.filter((m) => !m.verified)
    : (turn.originals ?? []).flatMap((o) =>
        o.stage === 'draft' &&
        o.source?.path &&
        o.artifactId &&
        !o.supersededBy &&
        !o.unavailable &&
        o.publication?.state !== 'writing'
          ? [{ sourceId: o.source.id, path: o.source.path }]
          : [],
      )
  const group = entries.length >= (turn.reversal ? 1 : 2) && entries.length <= 32
  return (
    <>
      {group && (
        <OriginalGroup
          key={turn.id + entries.map((o) => o.sourceId).join('/')}
          turn={turn}
          entries={entries}
        />
      )}
      {turn.originals?.map((target) => (
        <Original
          key={[
            turn.id,
            target.source?.id,
            target.pendingId,
            target.stage,
            target.publication?.id,
            target.supersededBy,
          ].join('/')}
          turn={turn}
          target={target}
          files={files}
        />
      ))}
    </>
  )
}

export function EarlierOriginal({
  task,
  origin,
  source,
}: {
  task: string
  origin: string
  source: string
}) {
  const { toast } = useDesk()
  const [data, set] = useState<Awaited<ReturnType<typeof client.original>>>()
  const [busy, wait] = useState(false)
  const target = data?.turn.originals?.find((o) => o.source?.id === source)
  if (data && target) return <Original target={target} turn={data.turn} files={data.artifacts} />
  async function load() {
    wait(true)
    try {
      set(await client.original(task, origin))
    } catch (e) {
      toast(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <button className="secondary" disabled={busy} onClick={() => void load()}>
      {tr('查看上次改稿')}
    </button>
  )
}
