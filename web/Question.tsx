import { RichText } from './Deferred.tsx'
import { ProgramSource } from './ProgramSource.tsx'
import { useEffect, useState } from 'react'
import { ChevronDown, CornerDownRight, Check, FileSearch, RotateCw } from 'lucide-react'
import type { Request, Turn } from '../src/protocol/views.ts'
import { mayAnswer, requestLabel, openQuestion } from '../src/protocol/decisions.ts'
import { useDesk } from './context.ts'
import { replyKey, type ReplyDraft as Draft } from './state/replies.ts'
import { read, save } from './state/drafts.ts'
import { client, message } from './state/session.ts'

const empty: Draft = { selected: [], text: '' }
function answers(draft: Draft) {
  const text = draft.text.trim()
  return text && !draft.selected.includes(text) ? [...draft.selected, text] : draft.selected
}

function CheckDetails({ turn, q }: { turn: Turn; q: Request }) {
  const { tool } = useDesk()
  const proof = q.verification!
  return (
    <>
      {proof.targets.length > 0 && <div className="check-target">{proof.targets.join(' · ')}</div>}
      <div className="check-facts">
        {proof.lines.map((line, i) => (
          <span key={i}>
            <Check />
            {line}
          </span>
        ))}
        {proof.after && (
          <span>
            <RotateCw />
            {proof.after}
          </span>
        )}
        {!proof.lines.length && <span>未配置写入前检查，请核对目标和参数。</span>}
        {turn.sources
          ?.filter((s) => proof.sourceIds.includes(s.id))
          .map((s) => (
            <button
              key={s.id}
              className="quiet"
              onClick={() => tool({ type: 'resource', resource: s.resource })}
            >
              <FileSearch />
              查看依据 {s.server} / {s.tool}
            </button>
          ))}
      </div>
      <div className="check-params">
        <small>即将提交的参数</small>
        <pre>{q.detail.slice(proof.parametersAt)}</pre>
      </div>
    </>
  )
}

function MethodDiff({ detail }: { detail: string }) {
  return (
    <pre className="diff method-diff" aria-label="拟更新的方法内容">
      {detail.split('\n').map((line, i) => (
        <span
          key={i}
          className={line.startsWith('− ') ? 'removed' : line.startsWith('+ ') ? 'added' : undefined}
        >
          {line}
        </span>
      ))}
    </pre>
  )
}

function TryMethod({ turn, q, done }: { turn: Turn; q: Request; done: boolean }) {
  const { send, nav, owner } = useDesk()
  const [show, expand] = useState(false)
  const [text, change] = useState('')
  const [files, select] = useState<File[]>([])
  const [busy, wait] = useState(false)
  const [problem, warn] = useState('')
  const c = q.methodChange
  if (!owner || !c) return null
  async function start() {
    if (busy || !text.trim()) return
    wait(true)
    warn('')
    try {
      const refs = await Promise.all(files.map((f) => client.upload(f.name, f)))
      const result = await send({
        kind: 'method.try',
        taskId: turn.taskId,
        turnId: turn.id,
        attempt: turn.attempt,
        revision: q.revision,
        requestId: q.id,
        text: text.trim(),
        files: refs.map((f) => f.id),
      })
      nav(result.taskId)
    } catch (e) {
      warn(message(e))
    } finally {
      wait(false)
    }
  }
  return (
    <>
      {c.trialTaskId && (
        <button className="quiet" onClick={() => nav(c.trialTaskId)}>
          查看试用任务
        </button>
      )}
      {!done && (
        <button className="quiet" disabled={busy} onClick={() => expand(!show)}>
          {show ? '收起试用' : '先拿另一份材料试用'}
        </button>
      )}
      {!done && show && (
        <div className="method-trial">
          <textarea
            aria-label="试用要求和材料"
            value={text}
            maxLength={64000}
            placeholder="粘贴另一份材料，或选择文件并说明要检查什么"
            onChange={(e) => change(e.target.value)}
          />
          <input
            type="file"
            aria-label="添加试用材料"
            multiple
            onChange={(e) => select(Array.from(e.target.files ?? []))}
          />
          <small>将单独试用一次。原任务继续等你确认，方法库保持不变。</small>
          {problem && <p role="alert">{problem}</p>}
          <button
            className="secondary"
            disabled={busy || !text.trim() || files.length > 24}
            onClick={() => void start()}
          >
            开始独立试用
          </button>
        </div>
      )}
    </>
  )
}

export function Question({ turn, q }: { turn: Turn; q: Request }) {
  const { send, canEdit, home } = useDesk()
  const key = replyKey(home, turn, q)
  const [draft, setDraft] = useState<Draft[]>(() => read(sessionStorage, key, []))
  const [busy, setBusy] = useState(false)
  const [preparation, prepare] = useState('')
  const [draftNames, setDraftNames] = useState('')
  const [problem, setProblem] = useState('')
  const done = !openQuestion(q, turn.revision, turn.status)
  const complete = q.fields?.map((_, i) => answers(draft[i] ?? empty))
  const count = complete?.filter((row) => row.length).length ?? 0
  const answer = draft[0]?.text ?? ''
  function change(index: number, d: Draft) {
    const next = draft.slice()
    next[index] = d
    setDraft(next)
    if (!save(sessionStorage, key, next)) setProblem('这个标签页无法暂存输入，请在刷新前提交。')
  }
  useEffect(() => {
    if (q.answer !== undefined) save(sessionStorage, key, null)
  }, [key, q.answer])
  async function respond(value: string | string[][]) {
    if (busy || (typeof value === 'string' ? !value.trim() : value.some((field) => !field.length)))
      return
    setBusy(true)
    setProblem('')
    try {
      await send({
        kind: 'request.respond',
        turnId: turn.id,
        taskId: turn.taskId,
        attempt: turn.attempt,
        revision: q.revision,
        requestId: q.id,
        answer: value,
      })
      save(sessionStorage, key, null)
    } catch (error) {
      setProblem(message(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div id={'decision-' + q.id} tabIndex={-1} className={'question ' + (done ? 'answered' : '')}>
      <strong>{q.title}</strong>
      {q.basis && (
        <details className="steps">
          <summary>
            提问时的资料版本
            <ChevronDown aria-hidden />
          </summary>
          {q.basis.materials.map((r) => (
            <p key={r.resourceId}>
              {r.name} · {r.hash.slice(0, 10)}
              {r.policy === 'snapshot' ? ' · 快照' : ''}
            </p>
          ))}
          {q.basis.editions.map((e) => (
            <p key={e.id}>
              {e.name} · 第 {e.version} 版
            </p>
          ))}
          {turn.sources
            ?.filter((s) => q.basis!.sources.includes(s.id))
            .map((s) => (
              <p key={s.id}>
                {s.server} / {s.tool} · {s.resource.hash.slice(0, 10)}
              </p>
            ))}
          {q.basis.more && <small>列出部分版本，操作前需核对最新资料。</small>}
        </details>
      )}
      {!!q.basis?.changed?.length && <small>答复时发现资料已变化 · {q.basis.changed.join('、')}</small>}
      {q.decidedBy && <small>由{q.decidedBy}处理</small>}
      {!done && home.access === 'control' && q.decision && mayAnswer(home, q) && (
        <small>
          本机已获授权 · {q.decision.server} / {q.decision.tool}
        </small>
      )}
      {q.verification ? (
        done ? (
          <details className="steps">
            <summary>查看当时的依据和参数</summary>
            <CheckDetails turn={turn} q={q} />
          </details>
        ) : (
          <CheckDetails turn={turn} q={q} />
        )
      ) : q.methodChange?.base && q.detail ? (
        done ? (
          <details className="steps">
            <summary>查看当时的改动</summary>
            <MethodDiff detail={q.detail} />
          </details>
        ) : (
          <MethodDiff detail={q.detail} />
        )
      ) : (
        q.detail && (!q.fields || (!canEdit && !done)) && <pre>{q.detail}</pre>
      )}
      {q.methodChange && <TryMethod turn={turn} q={q} done={done} />}
      {!done && home.access === 'owner' && q.program && <ProgramSource program={q.program} />}
      {done ? (
        <p>
          <CornerDownRight />
          {q.methodChange?.saved ? (
            <span>
              已保存「{q.methodChange.saved.name}」第 {q.methodChange.saved.revision} 版
              {q.methodChange.base &&
                q.methodChange.saved.id !== q.methodChange.base.id &&
                ' · 独立副本，原方法未变'}
            </span>
          ) : q.handoff && q.answer ? (
            q.answer === '允许一次' ? (
              '已处理，已交回助手'
            ) : (
              '保留人工接管'
            )
          ) : (
            (q.answer ?? '问题已关闭')
          )}
        </p>
      ) : canEdit && mayAnswer(home, q) ? (
        q.kind !== 'question' || q.options.length > 0 ? (
          <div className="line">
            {q.options.map((option) => (
              <button
                key={option}
                disabled={busy}
                className={
                  option === '允许一次' || (q.selection && option === '选择并继续')
                    ? 'primary'
                    : 'secondary'
                }
                onClick={() => respond(option)}
              >
                {q.handoff
                  ? option === '允许一次'
                    ? '已处理，交还助手'
                    : '暂不交还'
                  : q.methodChange?.base && option === '允许一次'
                    ? '确认更新方法'
                    : option}
              </button>
            ))}
          </div>
        ) : q.fields && complete ? (
          <form
            className="questions"
            onSubmit={(e) => {
              e.preventDefault()
              void respond(complete)
            }}
          >
            {q.fields.map(({ prompt, choices, multiple }, i) => {
              const row = draft[i] ?? empty
              return (
                <fieldset key={i} disabled={busy}>
                  <legend>
                    {i + 1}. {prompt}
                    {multiple && !!choices.length && <small>可多选</small>}
                  </legend>
                  {!!choices.length && (
                    <div className="line">
                      {choices.map((value) => {
                        const active = row.selected.includes(value)
                        return (
                          <button
                            key={value}
                            type="button"
                            aria-pressed={active}
                            onClick={() => {
                              const selected = active
                                ? row.selected.filter((s) => s !== value)
                                : multiple
                                  ? [...row.selected, value]
                                  : [value]
                              change(i, { selected, text: multiple ? row.text : '' })
                            }}
                          >
                            {active && <Check />}
                            {value}
                          </button>
                        )
                      })}
                    </div>
                  )}
                  <input
                    aria-label={'填写' + prompt}
                    maxLength={2000}
                    placeholder={
                      !choices.length
                        ? '输入回答…'
                        : multiple
                          ? '还可以补充其他选项…'
                          : '或填写其他答案…'
                    }
                    value={row.text}
                    onChange={(e) =>
                      change(i, {
                        selected: multiple || !e.target.value.trim() ? row.selected : [],
                        text: e.target.value,
                      })
                    }
                  />
                </fieldset>
              )
            })}
            <div className="line">
              <span>
                已答 {count} / {complete.length}
              </span>
              <button className="primary" disabled={busy || count !== complete.length}>
                提交回答
              </button>
            </div>
          </form>
        ) : (
          <form
            className="line"
            onSubmit={(e) => {
              e.preventDefault()
              void respond(answer)
            }}
          >
            <input
              aria-label="回答问题"
              placeholder="输入回答…"
              maxLength={64000}
              value={answer}
              disabled={busy}
              onChange={(e) => change(0, { selected: [], text: e.target.value })}
            />
            <button className="primary" disabled={busy || !answer.trim()}>
              回复
            </button>
          </form>
        )
      ) : (
        <p>{requestLabel(home, q)}。</p>
      )}
      {q.preparation?.history.map((p, i) => (
        <div className="prepare-history" key={i}>
          <small>
            {p.drafts?.length && p.end !== undefined
              ? '已保存 ' +
                p.drafts.filter((d) => d.artifactId).length +
                ' / ' +
                p.drafts.length +
                ' 份准备稿'
              : p.end !== undefined
                ? '已整理'
                : done
                  ? '准备记录'
                  : '等待期间正在准备'}{' '}
            · {p.goal}
          </small>
          {p.drafts?.map((d) => (
            <small key={d.name}>
              {d.name} ·{' '}
              {d.issue
                ? '需复查 · ' + d.issue
                : d.artifactId
                  ? '已保存独立草稿'
                  : done || p.end !== undefined
                    ? '未提前保存'
                    : '待准备'}
            </small>
          ))}
          {p.summary && <RichText text={p.summary} />}
        </div>
      ))}
      {!done &&
        canEdit &&
        q.kind === 'question' &&
        !q.forwarded &&
        !q.selection &&
        !q.methodSelection &&
        !q.originalSelection &&
        !q.handoff &&
        !q.program &&
        !q.windowRevision &&
        (!q.preparation || q.preparation.parked) &&
        (q.preparation?.history.length ?? 0) < 6 &&
        !turn.synthesis &&
        (q.yielded || turn.steps.some((step) => step.name === 'ask_user')) && (
          <details className="steps">
            <summary>
              暂不答复，先做其他准备
              <ChevronDown aria-hidden />
            </summary>
            <form
              className="prepare-entry"
              onSubmit={async (event) => {
                event.preventDefault()
                if (busy || !preparation.trim()) return
                setBusy(true)
                setProblem('')
                try {
                  await send({
                    kind: 'request.prepare',
                    taskId: turn.taskId,
                    turnId: turn.id,
                    attempt: turn.attempt,
                    revision: q.revision,
                    requestId: q.id,
                    text: preparation.trim(),
                    prepareFiles: draftNames.trim()
                      ? draftNames
                          .split(/[,，、\n]/u)
                          .map((s) => s.trim())
                          .filter(Boolean)
                      : undefined,
                  })
                  prepare('')
                  setDraftNames('')
                } catch (error) {
                  setProblem(message(error))
                } finally {
                  setBusy(false)
                }
              }}
            >
              <input
                aria-label="独立准备要求"
                placeholder="不依赖这次答复的查阅或整理工作"
                maxLength={1200}
                value={preparation}
                onChange={(e) => prepare(e.target.value)}
              />
              <input
                aria-label="独立草稿文件名"
                value={draftNames}
                onChange={(e) => setDraftNames(e.target.value)}
                placeholder="可选 · 草稿文件名，用逗号分隔"
                maxLength={1210}
              />
              <button className="secondary" disabled={busy || !preparation.trim()}>
                先准备
              </button>
            </form>
          </details>
        )}
      {problem && <p className="error">{problem}</p>}
    </div>
  )
}
