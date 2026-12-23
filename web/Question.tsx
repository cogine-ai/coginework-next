import { translation } from './i18n/language.ts'
import { decisionTitle, decisionDetail, decisionOption } from './i18n/decisions.ts'
import { requestLabel } from './i18n/receipts.ts'
import { tr } from './i18n/conversation.ts'
import { RichText } from './Deferred.tsx'
import { ProgramSource } from './ProgramSource.tsx'
import { useEffect, useState } from 'react'
import { ChevronDown, CornerDownRight, Check, FileSearch, RotateCw } from 'lucide-react'
import type { Request, Turn } from '../src/protocol/views.ts'
import { mayAnswer, openQuestion } from '../src/protocol/decisions.ts'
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
  const localized = translation(proof)
  return (
    <>
      {proof.targets.length > 0 && <div className="check-target">{proof.targets.join(' · ')}</div>}
      <div className="check-facts">
        {(localized?.lines ?? proof.lines).map((line, i) => (
          <span key={i}>
            <Check />
            {line}
          </span>
        ))}
        {proof.after && (
          <span>
            <RotateCw />
            {localized?.after ?? proof.after}
          </span>
        )}
        {!proof.lines.length && <span>{tr('未配置写入前检查，请核对目标和参数。')}</span>}
        {turn.sources
          ?.filter((s) => proof.sourceIds.includes(s.id))
          .map((s) => (
            <button
              key={s.id}
              className="quiet"
              onClick={() => tool({ type: 'resource', resource: s.resource })}
            >
              <FileSearch />
              {tr('查看依据 {0} / {1}', s.server, s.tool)}
            </button>
          ))}
      </div>
      <div className="check-params">
        <small>{tr('即将提交的参数')}</small>
        <pre>{q.detail.slice(proof.parametersAt)}</pre>
      </div>
    </>
  )
}

function MethodDiff({ detail }: { detail: string }) {
  return (
    <pre className="diff method-diff" aria-label={tr('拟更新的方法内容')}>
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
          {tr('查看试用任务')}
        </button>
      )}
      {!done && (
        <button className="quiet" disabled={busy} onClick={() => expand(!show)}>
          {show ? tr('收起试用') : tr('先拿另一份材料试用')}
        </button>
      )}
      {!done && show && (
        <div className="method-trial">
          <textarea
            aria-label={tr('试用要求和材料')}
            value={text}
            maxLength={64000}
            placeholder={tr('粘贴另一份材料，或选择文件并说明要检查什么')}
            onChange={(e) => change(e.target.value)}
          />
          <input
            type="file"
            aria-label={tr('添加试用材料')}
            multiple
            onChange={(e) => select(Array.from(e.target.files ?? []))}
          />
          <small>{tr('将单独试用一次。原任务继续等你确认，方法库保持不变。')}</small>
          {problem && <p role="alert">{problem}</p>}
          <button
            className="secondary"
            disabled={busy || !text.trim() || files.length > 24}
            onClick={() => void start()}
          >
            {tr('开始独立试用')}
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
    if (!save(sessionStorage, key, next)) setProblem(tr('这个标签页无法暂存输入，请在刷新前提交。'))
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
      <strong>{decisionTitle(q)}</strong>
      {q.basis && (
        <details className="steps">
          <summary>
            {tr('提问时的资料版本')}
            <ChevronDown aria-hidden />
          </summary>
          {q.basis.materials.map((r) => (
            <p key={r.resourceId}>
              {r.name} · {r.hash.slice(0, 10)}
              {r.policy === 'snapshot' ? tr(' · 快照') : ''}
            </p>
          ))}
          {q.basis.editions.map((e) => (
            <p key={e.id}>{tr('{0} · 第 {1} 版', e.name, e.version)}</p>
          ))}
          {turn.sources
            ?.filter((s) => q.basis!.sources.includes(s.id))
            .map((s) => (
              <p key={s.id}>
                {s.server} / {s.tool} · {s.resource.hash.slice(0, 10)}
              </p>
            ))}
          {q.basis.more && <small>{tr('列出部分版本，操作前需核对最新资料。')}</small>}
        </details>
      )}
      {!!q.basis?.changed?.length && (
        <small>{tr('答复时发现资料已变化 · {0}', q.basis.changed.join(tr('、')))}</small>
      )}
      {q.decidedBy && <small>{tr('由{0}处理', q.decidedBy)}</small>}
      {!done && home.access === 'control' && q.decision && mayAnswer(home, q) && (
        <small>{tr('本机已获授权 · {0} / {1}', q.decision.server, q.decision.tool)}</small>
      )}
      {q.verification ? (
        done ? (
          <details className="steps">
            <summary>{tr('查看当时的依据和参数')}</summary>
            <CheckDetails turn={turn} q={q} />
          </details>
        ) : (
          <CheckDetails turn={turn} q={q} />
        )
      ) : q.methodChange?.base && q.detail ? (
        done ? (
          <details className="steps">
            <summary>{tr('查看当时的改动')}</summary>
            <MethodDiff detail={decisionDetail(q)} />
          </details>
        ) : (
          <MethodDiff detail={decisionDetail(q)} />
        )
      ) : (
        q.detail && (!q.fields || (!canEdit && !done)) && <pre>{decisionDetail(q)}</pre>
      )}
      {q.methodChange && <TryMethod turn={turn} q={q} done={done} />}
      {!done && home.access === 'owner' && q.program && <ProgramSource program={q.program} />}
      {done ? (
        <p>
          <CornerDownRight />
          {q.methodChange?.saved ? (
            <span>
              {tr('已保存「{0}」第 {1} 版', q.methodChange.saved.name, q.methodChange.saved.revision)}
              {q.methodChange.base &&
                q.methodChange.saved.id !== q.methodChange.base.id &&
                tr(' · 独立副本，原方法未变')}
            </span>
          ) : q.handoff && q.answer ? (
            q.answer === '允许一次' ? (
              tr('已处理，已交回助手')
            ) : (
              tr('保留人工接管')
            )
          ) : q.answer !== undefined ? (
            decisionOption(q, q.answer)
          ) : (
            tr('问题已关闭')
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
                    ? tr('已处理，交还助手')
                    : tr('暂不交还')
                  : q.methodChange?.base && option === '允许一次'
                    ? tr('确认更新方法')
                    : decisionOption(q, option)}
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
                    {multiple && !!choices.length && <small>{tr('可多选')}</small>}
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
                    aria-label={tr('填写{0}', prompt)}
                    maxLength={2000}
                    placeholder={
                      !choices.length
                        ? tr('输入回答…')
                        : multiple
                          ? tr('还可以补充其他选项…')
                          : tr('或填写其他答案…')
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
              <span>{tr('已答 {0} / {1}', count, complete.length)}</span>
              <button className="primary" disabled={busy || count !== complete.length}>
                {tr('提交回答')}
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
              aria-label={tr('回答问题')}
              placeholder={tr('输入回答…')}
              maxLength={64000}
              value={answer}
              disabled={busy}
              onChange={(e) => change(0, { selected: [], text: e.target.value })}
            />
            <button className="primary" disabled={busy || !answer.trim()}>
              {tr('回复')}
            </button>
          </form>
        )
      ) : (
        <p>{tr('{0}。', requestLabel(home, q))}</p>
      )}
      {q.preparation?.history.map((p, i) => (
        <div className="prepare-history" key={i}>
          <small>
            {p.drafts?.length && p.end !== undefined
              ? tr(
                  '已保存 {0} / {1} 份准备稿',
                  p.drafts.filter((d) => d.artifactId).length,
                  p.drafts.length,
                )
              : p.end !== undefined
                ? tr('已整理')
                : done
                  ? tr('准备记录')
                  : tr('等待期间正在准备')}{' '}
            · {p.goal}
          </small>
          {p.drafts?.map((d) => (
            <small key={d.name}>
              {d.name} ·{' '}
              {d.issue
                ? tr('需复查 · {0}', d.issue)
                : d.artifactId
                  ? tr('已保存独立草稿')
                  : done || p.end !== undefined
                    ? tr('未提前保存')
                    : tr('待准备')}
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
              {tr('暂不答复，先做其他准备')}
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
                aria-label={tr('独立准备要求')}
                placeholder={tr('不依赖这次答复的查阅或整理工作')}
                maxLength={1200}
                value={preparation}
                onChange={(e) => prepare(e.target.value)}
              />
              <input
                aria-label={tr('独立草稿文件名')}
                value={draftNames}
                onChange={(e) => setDraftNames(e.target.value)}
                placeholder={tr('可选 · 草稿文件名，用逗号分隔')}
                maxLength={1210}
              />
              <button className="secondary" disabled={busy || !preparation.trim()}>
                {tr('先准备')}
              </button>
            </form>
          </details>
        )}
      {problem && <p className="error">{problem}</p>}
    </div>
  )
}
