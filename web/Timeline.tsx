import { receiptLabel, readbackLabel, coverage } from './i18n/receipts.ts'
import { hitLabel, describeSelection } from './i18n/tables.ts'
import { assistantName, modelName, displayedReply } from './i18n/labels.ts'
import { tr } from './i18n/conversation.ts'
import { language, translation } from './i18n/language.ts'
import { type CommonMessage, labelFor } from './i18n/common.ts'
import { MethodLearning } from './MethodLearning.tsx'
import { randomId } from '../src/protocol/envelope.ts'
import { FileReferences, ReadingLinks, SampleRow } from './ReadingLinks.tsx'
import { needsFollowUp } from '../src/protocol/outcome.ts'
import { FollowUps } from './FollowUps.tsx'
import { RemainingWork } from './RemainingWork.tsx'
import { OriginalChanges } from './OriginalChanges.tsx'
import { TurnChanges } from './TurnChanges.tsx'
import { ReviewResult } from './ReviewResult.tsx'
import { projectName } from '../src/protocol/project.ts'
import { ModelProgress } from './ModelProgress.tsx'
import { Question } from './Question.tsx'
import { tokens } from '../src/protocol/usage.ts'
import { yuan } from '../src/protocol/money.ts'
import { NextAction } from './NextAction.tsx'
import { Submitted } from './Submitted.tsx'
import { turnFiles, currentDelegations } from '../src/protocol/revisions.ts'
import { editionOf, deliveryTarget, verifiedFiles } from '../src/protocol/delivery.ts'
import { EditPrompt } from './EditPrompt.tsx'
import { QueueRow } from './QueueRow.tsx'
import { RichText } from './Deferred.tsx'
import { useState, useRef, useLayoutEffect, type RefObject } from 'react'
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ArrowDown,
  Copy,
  GitFork,
  Pencil,
  MessagesSquare,
  Check,
  RotateCw,
  Square,
  Flag,
  ArrowUpRight,
  TriangleAlert,
  Activity,
  BookMarked,
  Workflow,
  Paperclip,
} from 'lucide-react'
import { joinHead, type Page } from './state/history.ts'
import type { Turn, Artifact, Item, Resource, Step } from '../src/protocol/views.ts'
import { client, message, useLive } from './state/session.ts'
import { useDesk } from './context.ts'
import { Avatar, FileIcon, IconButton, shortTime, sizeText, Spinner } from './ui.tsx'

const labels: Record<string, CommonMessage> = {
  read_material: '查看材料',
  check_delivery: '核对交付依据',
  compare_states: '核对前后变化',
  compare_lists: '比对两份清单',
  calculate: '复算数值',
  find_methods: '查询已存方法',
  respond_notes: '回应批注',
  try_page: '试用互动页',
  ask_user: '询问你',
  find_assistants: '查询助手',
  save_assistant: '保存助手',
  report_progress: '记录目标进展',
  fill_pdf: '填写 PDF 表单',
  summarize_table: '汇总表格',
  analyze_table: '分组统计',
  select_rows: '按来源核对记录',
  write_document: '写入文档',
  edit_document: '局部修改文档',
  use_document: '核对已有成果',
  create_poster: '绘制海报',
  replace_photo: '替换图片',
  workspace_files: '检查目录',
  plan_recurring: '创建周期计划',
  plan_once: '创建一次性计划',
  recall: '查找历史',
  save_method: '保存方法',
  record_decisions: '核对逐项判定',
  more_tools: '展开所需工具',
  remember_preference: '保存偏好',
  inspect_window: '读取窗口',
  act_on_window: '操作并读回',
  handoff_window: '请你接管',
  delegate_research: '委派独立查证',
  research_page: '查看后续依据',
  search_workspace: '查找目录正文',
  mcp_catalog: '查询 MCP 工具',
  mcp_call: '调用 MCP 工具',
  mcp_read_many: '批量查询外部资料',
  read_skill: '读取技能',
  run_skill: '运行技能程序',
  find_skills: '查询技能',
  render_cut: '导出短片',
  create_cut: '建立短片工程',
  replace_clip: '替换片段',
  load_plugin: '载入插件工具',
}

function LookupLinks({ lookup, steps }: { lookup: NonNullable<Step['lookup']>; steps: Step[] }) {
  const { tool } = useDesk()
  const skipped = lookup.skipped
  const info =
    skipped &&
    [
      skipped.binary && tr('非 UTF-8 文本 {0} 份', skipped.binary),
      skipped.oversize && tr('超过 2 MB {0} 份', skipped.oversize),
      skipped.unreadable && tr('无法读取 {0} 份', skipped.unreadable),
      skipped.unlisted && tr('部分目录未列完'),
    ]
      .filter(Boolean)
      .join(' · ')
  return (
    <>
      {info && <small>{info}</small>}
      {lookup.hits?.map((hit) => {
        const ref = steps.find(
          (s) =>
            s.reading?.resource.rootId === lookup.rootId &&
            s.reading.resource.path === hit.path &&
            s.reading.resource.hash === hit.hash,
        )?.reading?.resource
        const label = tr('{0} 第 {1} 行', hit.path, hit.line)
        return ref ? (
          <button
            className="quiet hit-source"
            key={hit.path}
            aria-label={tr('定位命中 {0}', label)}
            onClick={() =>
              tool({
                type: 'resource',
                resource: ref,
                point: { offset: hit.offset, query: hit.query, ordinal: hit.ordinal },
                focusId: randomId(),
              })
            }
          >
            {label}
            <ArrowUpRight />
          </button>
        ) : (
          <small key={hit.path}>{tr('{0} · 仅检索到片段', label)}</small>
        )
      })}
    </>
  )
}
function Steps({ steps }: { steps: Step[] }) {
  return (
    <details className="steps">
      <summary>
        <Workflow />
        {tr('{0} 个操作', steps.length)}
        <ChevronDown />
      </summary>
      {steps.map((s) => (
        <div key={s.id} className="step-row">
          {s.status === 'done' ? <Check /> : s.status === 'error' ? <TriangleAlert /> : <Spinner />}
          <div>
            {labelFor(labels, s.name) ?? s.name.replace(/^cw_(.+)_[a-f0-9]{12}$/, tr('插件 · $1'))}
            {s.summary && <small>{s.summary}</small>}
            {s.lookup && <LookupLinks lookup={s.lookup} steps={steps} />}
          </div>
        </div>
      ))}
    </details>
  )
}
function Reply({ turn, busy }: { turn: Turn; busy: boolean }) {
  const { session } = useDesk()
  const frame = useLive(session, turn.id, turn.attempt, busy)
  if (!busy && !turn.reply) return null
  if (frame?.saving)
    return (
      <>
        {frame.text && <div className="plain live-text">{frame.text}</div>}
        <span className="doing" role="status">
          <Spinner />
          {tr('主机暂时无法保存，正在重试。请检查存储空间。')}
        </span>
      </>
    )
  if (turn.status === 'stopping')
    return (
      <span className="doing">
        <Spinner />
        {tr('正在停止…')}
      </span>
    )
  if (turn.status === 'waiting') return null
  if (
    frame?.text &&
    turn.correction?.state === 'received' &&
    (frame.revision ?? 0) < turn.correction.revision
  )
    return (
      <>
        <details className="steps" key={turn.correction.revision}>
          <summary>
            {tr('查看调整前的草稿')}
            <ChevronDown />
          </summary>
          <div className="plain">{frame.text}</div>
        </details>
        <span className="doing" role="status">
          <Spinner />
          {tr('正在等待模型接收补充要求…')}
        </span>
      </>
    )
  const text = frame?.text ?? displayedReply(turn)
  if (!text && !frame?.step && frame?.modelWait) return <ModelProgress wait={frame.modelWait} />
  return text ? (
    <div className={busy ? 'live-text' : undefined}>
      <FileReferences steps={turn.steps}>
        <RichText text={text} streaming={busy} />
      </FileReferences>
      {busy && <i aria-hidden="true" />}
    </div>
  ) : (
    <span className="doing">
      <Spinner />
      {frame?.step ? (labelFor(labels, frame.step) ?? frame.step) : tr('正在处理…')}
    </span>
  )
}
function DeliveryEvidence({
  turn,
  resources,
}: {
  turn: Turn
  resources: ReadonlyMap<string, Resource>
}) {
  const proof = turn.prerequisite?.proof
  const { tool } = useDesk()
  if (!turn.verified || !proof || turn.status !== 'done') return null
  const facts = proof.facts ?? [{ source: proof.source, value: proof.value, field: undefined }]
  return (
    <details
      className="steps source-records delivery-evidence"
      onToggle={({ currentTarget }) => {
        if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }}
    >
      <summary>
        <Check />
        <span>{tr('交付依据 · {0}', proof.keys.join(' / '))}</span>
        <ChevronDown />
      </summary>
      {proof.inputs.map((input) => {
        const source = resources.get(input.resourceId)
        const values = facts
          .filter((f) => f.source === input.resourceId)
          .map((f) => [f.field, f.value].filter(Boolean).join(' '))
        const label = (
          <span>
            {input.name}
            <small>{values.join(tr('、')) || tr('核对原单')}</small>
          </span>
        )
        return source?.hash === input.hash ? (
          <button
            key={input.resourceId}
            className="pick-row"
            onClick={() => tool({ type: 'resource', resource: source })}
          >
            <FileIcon file={source} />
            {label}
            <ArrowUpRight />
          </button>
        ) : (
          <div key={input.resourceId} className="pick-row">
            {label}
            <small>{tr('当时的原件不可用')}</small>
          </div>
        )
      })}
      <small className="muted">{tr('这里保留了交付时核对的版本。')}</small>
    </details>
  )
}

export function ResultFile({ file, turn }: { file: Artifact; turn?: Turn }) {
  const { tool, item } = useDesk()
  const own = turn ? file.editions.findLast((e) => editionOf(e, turn)) : undefined
  const receipt =
    turn && own
      ? verifiedFiles(turn).find(
          (f) =>
            f.resourceId === own.resource.id &&
            f.version === own.version &&
            f.hash === own.resource.hash,
        )
      : undefined
  const verified = receipt?.archive ?? receipt
  const latest = file.editions.at(-1)!
  const pinned = !!(
    turn &&
    own &&
    (verified || file.editions.some((e) => e.turnId && e.turnId !== turn.id && e.version > own.version))
  )
  const selected = pinned ? own! : latest
  const proof = turn?.tableChecks?.findLast(
    (p) =>
      p.artifactId === file.id && p.version === selected.version && p.hash === selected.resource.hash,
  )
  const gap = turn?.tableGaps?.find((p) => p.artifactId === file.id && p.version === selected.version)
  const independent =
    selected.preparedFor &&
    (turn?.prerequisite?.independentDrafts?.includes(file.name) ||
      !turn?.requests.find((q) => q.id === selected.preparedFor)?.answer)
  const superseded = turn && !own
  const queued =
    turn &&
    own &&
    own.version === file.version &&
    item?.task.id === turn.taskId &&
    item.turns.findLast((t) => t.status !== 'queued')?.id === turn.id &&
    item.turns.find((t) => t.status === 'queued')
  return (
    <button
      className="result-file"
      onClick={() => tool({ type: 'artifact', id: file.id, version: selected.version })}
    >
      <FileIcon file={file} />
      <span>
        <span className="result-label">
          <span className="ellipsis">
            {file.kind === 'cut'
              ? file.name.replace(/\.cwcut\.json$/, '')
              : projectName(file, selected)}
          </span>
          {selected.version !== file.version && <span>{tr('最新第 {0} 版', file.version)}</span>}
        </span>
        <small>
          {tr(
            '{0}{1}第 {2} 版 · {3}',
            independent ? tr('独立草稿 · ') : '',
            superseded ? tr('先前输出 · ') : '',
            selected.version,
            selected.adjustment
              ? tr('修订后合计 {0} 元', yuan(selected.adjustment.total))
              : selected.report
                ? tr('{0} 笔 · 净额 {1} 元', selected.report.rows, yuan(selected.report.net))
                : file.kind === 'cut'
                  ? tr('短片工程')
                  : file.kind === 'design'
                    ? selected.bundle
                      ? tr('海报工程 · 含图片')
                      : tr('分层海报')
                    : sizeText(selected.resource.size),
          )}
        </small>
        {selected.trial && (
          <small>
            {selected.trial.state === 'passed'
              ? tr(
                  '已试用{0} · {1}',
                  selected.trial.action?.next?.length
                    ? tr('连续 {0} 步', selected.trial.action.next.length + 1)
                    : selected.trial.action
                      ? tr(
                          '「{0}」',
                          (selected.trial.controls?.[0] ?? selected.trial.action.target).slice(0, 30),
                        )
                      : '',
                  selected.trial.pending
                    ? tr('另有待核对操作')
                    : selected.trial.action?.reopen
                      ? tr('重开后进度保留')
                      : tr('操作符合预期'),
                )
              : selected.trial.state === 'opened'
                ? tr('可打开 · 尚未试用控件')
                : selected.trial.state === 'observed'
                  ? tr('已操作 · 尚未核对结果')
                  : selected.trial.state === 'failed'
                    ? tr('试用未通过 · 文件可查看')
                    : tr('已保存 · 尚未试用')}
          </small>
        )}
        {proof && !gap && (
          <small>
            {proof.sourceName} · {describeSelection(proof.selection)} ·{' '}
            {proof.result === 'matched' ? tr('已逐格核对 {0} 条', proof.actual) : tr('待核对')}
          </small>
        )}
        {gap && <small>{tr('草稿 · {0}', gap.detail)}</small>}
        {selected.report?.gross !== undefined && selected.report.refund !== undefined && (
          <small>
            {tr('原金额 {0} · 退款 {1}', yuan(selected.report.gross), yuan(selected.report.refund))}
          </small>
        )}
        {queued && (
          <small>
            {queued.held || item?.task.paused
              ? tr('还有一条要求等你发送，本版未包含')
              : tr('后续要求排队中，本版未包含')}
          </small>
        )}
        {verified && !gap && (
          <span className="verified-file" title={verified.name + ' · ' + verified.hash}>
            <Check />
            {receipt?.archive ? tr('已核对工程包') : tr('已核对原件')} · {verified.hash.slice(0, 10)}
          </span>
        )}
      </span>
      <ArrowUpRight />
    </button>
  )
}
function Exchange({
  turn,
  resources,
  artifacts,
}: {
  turn: Turn
  resources: ReadonlyMap<string, Resource>
  artifacts: Artifact[]
}) {
  const { agent, item, owner, home, act, send, nav, tool, toast, modal, canEdit } = useDesk()
  const busy = ['running', 'waiting', 'stopping'].includes(turn.status)
  const readers = currentDelegations(turn)
  const checking = turn.review?.status === 'checking'
  const followUp = needsFollowUp(turn)
  const [editing, setEditing] = useState(false)
  const [copied, setCopied] = useState(false)
  const fork = async (mode: 'aside' | 'fork') => {
    try {
      const r = await send({
        kind: 'task.branch',
        mode,
        taskId: turn.taskId,
        fromTurn: turn.status === 'done' ? turn.id : undefined,
      })
      nav(r.taskId)
    } catch (e) {
      toast(message(e))
    }
  }
  const model = home.models.find((m) => m.id === turn.model)
  return (
    <article className="exchange" data-turn={turn.id} aria-label={tr('对话轮次')}>
      {editing && (
        <EditPrompt
          turn={turn}
          files={turnFiles(turn)
            .map((id) => resources.get(id))
            .filter((r) => !!r)}
          close={() => setEditing(false)}
        />
      )}
      <Submitted turn={turn} resources={resources} />
      {turn.schedule?.hit && (
        <details className="steps">
          <summary>{tr('计划命中 {0}', hitLabel(turn.schedule.hit))}</summary>
          {tr('{0} · 附件为本次命中的快照', turn.schedule.hit.label)}
        </details>
      )}
      <div className="assistant-head">
        <Avatar agent={agent} />
        <strong>{assistantName(agent)}</strong>
        <span>{model ? modelName(model) : turn.model}</span>
        <span className="push" />
        <time>{shortTime(turn.created)}</time>
      </div>
      <div className="answer">
        {owner && (turn.experiment || turn.lesson) && <MethodLearning turn={turn} />}
        {turn.example && (
          <details className="steps" open={!busy}>
            <summary>{tr('公开样例 · 验收条件')}</summary>
            <p className="plain">{turn.example.checks}</p>
            {turn.example.results?.map((r, i) => (
              <p key={i}>
                {r.passed ? tr('已核对') : tr('未通过')} · {r.text}
              </p>
            ))}
            {!!turn.example.results && !turn.example.results.length && (
              <small>{tr('请按以上条件核对实际结果。')}</small>
            )}
          </details>
        )}
        {turn.methodTrial && (
          <button className="quiet parent-link" onClick={() => nav(turn.methodTrial!.taskId)}>
            {tr('试用「{0}」 · 返回原任务', turn.methodTrial.name)}
          </button>
        )}
        {turn.sample && (busy || !turn.reply) && <SampleRow sample={turn.sample} />}
        {turn.recovery && (
          <details className="steps">
            <summary>
              {tr('已恢复工作')}
              {turn.recovery.completed > 0 && tr(' · 保留 {0} 个已完成步骤', turn.recovery.completed)}
            </summary>
            <small>
              {tr(
                '重启时 · {0} · 待处理 {1} 项',
                {
                  waiting: tr('等待回复'),
                  verify: tr('有外部操作需要核对'),
                  stopping: tr('正在停止'),
                  changed: tr('收到新要求'),
                  resume: tr('继续处理'),
                }[turn.recovery.mode],
                turn.recovery.pending.length,
              )}
            </small>
          </details>
        )}
        {!!turn.steps.length && <Steps steps={turn.steps} />}
        {turn.synthesis && !turn.answerRepair && !checking && (
          <div className="muted" role="status">
            {
              {
                blocked: tr('重复提交条件未满足'),
                polling: tr('本次查询没有新进展'),
                cycle: tr('原件中的线索回到起点'),
                repeated: tr('多次查到相同内容'),
                budget: tr('已预留时间整理答案'),
                requested: tr('已收到结束检索的要求'),
                rounds: tr('即将达到本轮调用上限'),
              }[turn.synthesis.reason]
            }
            {busy ? tr('，正在整理已有资料。') : tr('。本轮查阅 {0} 次。', turn.synthesis.reads)}
          </div>
        )}
        {busy && turn.answerRepair && !checking && (
          <div className="muted" role="status">
            {tr('正在根据已有结果补写答复，不重复执行操作。')}
          </div>
        )}
        {!!turn.delegations?.length && (
          <section className="team-reads" aria-label={tr('并行查证')}>
            <strong>
              {tr(
                '并行查证 · {0} / {1}',
                readers.filter((d) => d.state === 'done').length,
                readers.length,
              )}
            </strong>
            {turn.delegations.map((d) => (
              <div className="turn-change" key={d.turnId}>
                <button className="quiet" onClick={() => nav(d.taskId)}>
                  <span className="ellipsis">
                    {d.assistant} · {d.question}
                  </span>
                  <small>
                    {!readers.includes(d) && tr('此前 · ')}
                    {
                      {
                        running: tr('查阅中'),
                        waiting: tr('等待回复'),
                        done: tr('已返回'),
                        partial: tr('待补充'),
                        failed: tr('失败'),
                        stopped: tr('已停止'),
                      }[d.state]
                    }
                  </small>
                  <ArrowUpRight />
                </button>
                {d.result && (
                  <details>
                    <summary>{tr('查证结果 · {0} 份依据', d.sourceCount ?? d.sources.length)}</summary>
                    {((d.sourceCount ?? 0) > d.sources.length ||
                      (d.resultLength ?? 0) > d.result.length) && (
                      <small>{tr('当前仅展示部分内容，点击上方查证任务查看全部。')}</small>
                    )}
                    <p>{d.result}</p>
                    {d.sources.map((f) => (
                      <button
                        key={f.id}
                        className="quiet"
                        onClick={() => tool({ type: 'resource', resource: f })}
                      >
                        {d.cited?.includes(f.id) && tr('已引用 · ')}
                        {f.path ?? f.name}
                        <ArrowUpRight />
                      </button>
                    ))}
                  </details>
                )}
              </div>
            ))}
          </section>
        )}
        {turn.requests.map((q) => (
          <Question key={[turn.attempt, q.id, q.revision].join('/')} q={q} turn={turn} />
        ))}
        {turn.actions?.map((action) => {
          const observation = turn.sources?.find((s) => s.id === action.readback?.sourceId)
          return (
            <div key={action.id} className="action-receipt" data-state={action.state}>
              <span
                className={action.state === 'confirmed' || action.replacedBy ? 'muted' : 'attention'}
              >
                {[
                  action.name === 'window/action' ? tr('窗口操作') : action.name,
                  action.target,
                  receiptLabel(action),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {action.readback && (
                <span data-match={action.readback.status}>
                  {readbackLabel(action.readback)}
                  {action.state === 'unknown' &&
                    action.readback.status === 'matched' &&
                    tr('，本次提交仍待确认')}
                </span>
              )}
              {observation && (
                <button
                  className="quiet"
                  onClick={() => tool({ type: 'resource', resource: observation.resource })}
                >
                  {tr('查看核对记录 ')}
                  <ArrowUpRight />
                </button>
              )}
            </div>
          )
        })}
        {!!turn.calculations?.length && (
          <details className="steps calculations">
            <summary>
              {tr('复算 · {0} 项', turn.calculations.length)}
              <ChevronDown />
            </summary>
            <small>{tr('助手选择取值与算式，主机独立计算')}</small>
            {turn.calculations.map((c, i) => (
              <div key={i}>
                {c.duringPreparation && <small>{tr('等待期间试算')}</small>}
                <strong>{c.label}</strong>　
                <code>
                  {c.expression} → {c.value}
                  {c.unit}
                </code>
                {c.file && (
                  <small>
                    {c.file} · {c.at}
                  </small>
                )}
                {c.sources?.map((s, j) => (
                  <small key={j}>
                    {s.name} · {s.quote}
                  </small>
                ))}
              </div>
            ))}
            {turn.calculationGap && <p>{turn.calculationGap}</p>}
          </details>
        )}
        {turn.review && turn.review.status !== 'passed' && (
          <ReviewResult turn={turn} resources={resources} />
        )}
        {((turn.status === 'failed' && deliveryTarget(turn)) || checking || followUp) && turn.reply ? (
          <details className="steps">
            <summary>
              {checking || followUp ? tr('查看初稿') : tr('查看未通过交付检查的回复')}
              <ChevronDown />
            </summary>
            <FileReferences steps={turn.steps}>
              <RichText text={displayedReply(turn)} />
            </FileReferences>
          </details>
        ) : (
          !checking && <Reply turn={turn} busy={busy} />
        )}
        {turn.review?.status === 'passed' && <ReviewResult turn={turn} resources={resources} />}
        {turn.prerequisite?.proof && <DeliveryEvidence turn={turn} resources={resources} />}
        <OriginalChanges turn={turn} files={artifacts} />
        <RemainingWork turn={turn} />
        {(turn.sample || turn.steps.some((s) => s.reading)) && (
          <ReadingLinks
            steps={turn.steps}
            initial={!busy && turn.reply ? turn.sample?.reading : undefined}
          />
        )}
        {turn.assistants?.map((change) => {
          const target = home.agents.find((a) => a.id === change.id)
          if (!target) return null
          return (
            <button
              key={change.id + '-' + change.revision}
              className="result-file assistant-change"
              onClick={() => nav(undefined, target.id)}
              disabled={target.archived}
            >
              <Avatar agent={target} />
              <span className="ellipsis">
                {change.created ? tr('已创建') : tr('已更新')} · {change.name}
                <small>
                  {tr(
                    '{0} · 第 {1} 版',
                    target.archived ? tr('已归档') : tr('用「{0}」开始新任务', target.name),
                    change.revision,
                  )}
                </small>
              </span>
              <ArrowUpRight />
            </button>
          )
        })}
        {!!turn.sources?.length && (
          <details className="steps source-records">
            <summary>
              <Paperclip />
              {tr('{0} 份外部来源副本', turn.sources.length)}
              <ChevronDown />
            </summary>
            {turn.sources.map((s) => (
              <button
                key={s.id}
                className="pick-row"
                onClick={() => tool({ type: 'resource', resource: s.resource })}
              >
                <FileIcon file={s.resource} />
                <span>
                  {s.server} / {s.tool}
                  <small className="wrap">{coverage(s)}</small>
                  <small>
                    {new Date(s.captured).toLocaleString(language())} · {s.resource.hash.slice(0, 10)}
                  </small>
                </span>
                <ArrowUpRight />
              </button>
            ))}
            <small className="muted">
              {tr('仅记录调用当时的返回内容。了解最新进展请重新查询来源。')}
            </small>
          </details>
        )}
        {turn.status === 'stopped' && (
          <div className="muted">
            {turn.windowLabel
              ? turn.error?.includes('窗口')
                ? translation(turn)?.error || turn.error
                : tr('已停止当前运行。先核对上次操作，重新附上窗口后再发送新消息。')
              : tr('已停止当前运行')}
          </div>
        )}
        {turn.status === 'failed' && !followUp && (
          <div className="error">
            <TriangleAlert />
            {translation(turn)?.error || turn.error || tr('执行未完成')}
          </div>
        )}
        {followUp && (
          <div className="muted">{tr('初稿已保留。可在下方补充要求或原件，继续核对。')}</div>
        )}
        {verifiedFiles(turn).map((f) =>
          f.reused && !turn.legacy ? (
            <button
              className="result-file adopted"
              key={f.reused.artifactId}
              onClick={() => tool({ type: 'artifact', id: f.reused!.artifactId, version: f.version })}
            >
              <Check aria-hidden="true" />
              <span>
                <strong>{tr('沿用「{0}」第 {1} 版', f.name, f.version)}</strong>
                <small>{f.reused.reason}</small>
              </span>
            </button>
          ) : null,
        )}
        <TurnChanges turn={turn} artifacts={artifacts} />
        {!!artifacts.length && (
          <div className="result-list">
            {artifacts.map((a) => (
              <ResultFile key={a.id} file={a} turn={turn} />
            ))}
          </div>
        )}
        <div className="response-tools">
          {turn.reply && !busy && (
            <IconButton
              label={followUp ? tr('复制初稿') : tr('复制回答')}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(displayedReply(turn))
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1600)
                } catch {
                  toast(tr('当前浏览器不支持自动复制，请选择文字后复制。'))
                }
              }}
            >
              {copied ? <Check /> : <Copy />}
            </IconButton>
          )}
          {canEdit && (
            <>
              {turn.status === 'done' &&
                !turn.experiment &&
                item?.task.parent?.mode !== 'delegate' &&
                !turn.legacy &&
                !item?.task.archived && (
                  <IconButton label={tr('编辑并重新运行')} onClick={() => setEditing(true)}>
                    <Pencil />
                  </IconButton>
                )}
              {!turn.experiment && turn.status === 'done' && (
                <IconButton label={tr('从这里分叉')} onClick={() => fork('fork')}>
                  <GitFork />
                </IconButton>
              )}
              {!turn.experiment && (turn.status === 'done' || busy) && (
                <IconButton label={tr('发起侧聊')} onClick={() => fork('aside')}>
                  <MessagesSquare />
                </IconButton>
              )}
              {owner && turn.status === 'done' && (
                <IconButton label={tr('保存为方法')} onClick={() => modal('methodFromTask', turn.id)}>
                  <BookMarked />
                </IconButton>
              )}
              {!turn.legacy &&
                !followUp &&
                !turn.windowLabel &&
                item?.task.parent?.mode !== 'delegate' &&
                (turn.status === 'stopped' || turn.status === 'failed') &&
                !item?.task.active && (
                  <button
                    className="quiet"
                    onClick={() =>
                      act({
                        kind: 'run.retry',
                        taskId: turn.taskId,
                        turnId: turn.id,
                        attempt: turn.attempt,
                        model: item?.task.model,
                      })
                    }
                  >
                    <RotateCw />
                    {turn.answerRepair ? tr('继续生成答复') : tr('重试')}
                  </button>
                )}
              {turn.status === 'running' &&
                !checking &&
                !turn.answerRepair &&
                !turn.synthesis &&
                !deliveryTarget(turn) &&
                turn.model !== 'workbench' &&
                turn.steps.some((s) => s.status === 'done' && s.reading) && (
                  <button
                    className="quiet"
                    onClick={() =>
                      act({
                        kind: 'run.revise',
                        taskId: turn.taskId,
                        turnId: turn.id,
                        revision: turn.revision,
                        attempt: turn.attempt,
                        text: '',
                        finishReading: true,
                      })
                    }
                  >
                    {tr('用已有资料回答')}
                  </button>
                )}
              {busy && (
                <button
                  className="quiet"
                  disabled={turn.status === 'stopping'}
                  onClick={() =>
                    act({
                      kind: 'run.stop',
                      taskId: turn.taskId,
                      turnId: turn.id,
                      attempt: turn.attempt,
                    })
                  }
                >
                  <Square />
                  {tr('停止')}
                </button>
              )}
            </>
          )}
          {owner && (
            <IconButton label={tr('运行记录')} onClick={() => modal('trace', turn.id)}>
              <Activity />
            </IconButton>
          )}
          {turn.usage && (
            <small
              title={[
                tr('输入 {0}', turn.usage.input),
                turn.usage.cacheRead && tr('缓存读取 {0}', turn.usage.cacheRead),
                turn.usage.cacheWrite && tr('缓存写入 {0}', turn.usage.cacheWrite),
                tr('输出 {0}', turn.usage.output),
                turn.usage.reasoning && tr('其中推理 {0}', turn.usage.reasoning),
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {turn.usage.partial ? tr('至少 ') : ''}
              {tokens(turn.usage).toLocaleString(language())} tokens
            </small>
          )}
        </div>
      </div>
    </article>
  )
}

function ScrollEnd({ port }: { port: RefObject<HTMLDivElement | null> }) {
  return (
    <button
      className="to-end"
      aria-label={tr('跳到最新消息')}
      onClick={() => {
        port.current?.scrollTo({ top: port.current.scrollHeight, behavior: 'instant' })
      }}
    >
      <ArrowDown />
    </button>
  )
}
function Reconcile({ effect }: { effect: Item['effects'][number] }) {
  const { owner, item, act } = useDesk()
  const [evidence, set] = useState('')
  return (
    <div className="question">
      <strong>
        {[effect.name === 'window/action' ? tr('窗口操作') : effect.name, effect.target]
          .filter(Boolean)
          .join(' · ')}{' '}
        ·{' '}
        {effect.state === 'issued'
          ? tr('已派发')
          : effect.state === 'queued'
            ? tr('已排队，等待完成')
            : tr('需要核对结果')}
      </strong>
      <FollowUps effectId={effect.id} />
      {owner && (effect.state === 'unknown' || effect.state === 'queued') && (
        <>
          <p>{tr('在目标系统检查是否已执行。确认结果前不会自动重复操作。')}</p>
          <input
            value={evidence}
            onChange={(e) => set(e.target.value)}
            placeholder={tr('填写核对依据')}
          />
          <div className="actions">
            {(['confirmed', 'denied'] as const).map((outcome) => (
              <button
                disabled={!evidence.trim()}
                className="secondary"
                key={outcome}
                onClick={() =>
                  act({
                    kind: 'effect.resolve',
                    taskId: item!.task.id,
                    turnId: effect.turnId,
                    effectId: effect.id,
                    evidence,
                    outcome,
                  })
                }
              >
                {outcome === 'confirmed' ? tr('已执行') : tr('未执行')}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
function nearEnd(el: HTMLElement) {
  return el.scrollHeight - el.clientHeight - el.scrollTop < 78
}

export function Timeline() {
  const { item, modal, nav, toast, owner, home } = useDesk()
  const { task, turns } = item!
  const [older, extend] = useState<Page[]>([])
  const head = useRef(item!)
  const [pending, setPending] = useState(false)
  const [away, setAway] = useState(false)
  const pages = [...older, item!]
  const queue = turns.filter((t) => t.status === 'queued')
  const port = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const before = pages[0]!.before
  useLayoutEffect(() => {
    const previous = head.current
    if (previous === item) return
    head.current = item!
    const reading = !follow.current
    extend((loaded) => joinHead(loaded, previous, item!, reading))
  }, [item])
  const anchor = useRef<{ height: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const viewport = port.current!,
      body = list.current!
    function scroll() {
      // A keyboard dismissal or a collapsing question can reveal the
      // newest action without a scroll event. Keep the reader's anchor
      // when still reading earlier replies.
      if (!follow.current) {
        if (!nearEnd(viewport)) return
        follow.current = true
        setAway(false)
      }
      viewport.scrollTop = viewport.scrollHeight
    }
    scroll()
    // Applying scrollTop while WebKit is still delivering size changes can
    // force layout again. Follow the newest size once, after layout. Check
    // follow again there so an intervening user scroll always wins.
    let frame = 0
    const watch = new ResizeObserver(() => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          scroll()
        })
    })
    watch.observe(body)
    watch.observe(viewport)
    return () => {
      watch.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  useLayoutEffect(() => {
    if (anchor.current && port.current) {
      port.current.scrollTop = anchor.current.top + port.current.scrollHeight - anchor.current.height
      anchor.current = null
    }
  }, [older])
  async function more() {
    if (!before || pending) return
    setPending(true)
    try {
      const page = await client.item(task.id, before)
      const viewport = port.current
      if (!viewport) return
      anchor.current = { height: viewport.scrollHeight, top: viewport.scrollTop }
      follow.current = false
      extend((old) => {
        if ((old[0] ?? head.current).before !== before) {
          anchor.current = null
          return old
        }
        return [page, ...old]
      })
    } catch (e) {
      toast(message(e))
    } finally {
      setPending(false)
    }
  }
  const rows = Array.from(
    new Map(
      pages.flatMap((page) =>
        page.turns.filter((t) => t.status !== 'queued').map((t) => [t.id, t] as const),
      ),
    ).values(),
  )
  const resources = new Map(pages.flatMap((p) => p.resources.map((r) => [r.id, r] as const)))
  const originals = new Map<string, Artifact[]>()
  const artifacts = new Map(pages.flatMap((page) => page.artifacts.map((a) => [a.id, a] as const)))
  for (const file of artifacts.values()) {
    for (const id of new Set(file.editions.map((e) => e.turnId))) {
      if (id) originals.set(id, [...(originals.get(id) ?? []), file])
    }
  }
  return (
    <section className="thread">
      <div
        className="thread-scroll"
        ref={port}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = nearEnd(el)
          setAway(!follow.current)
        }}
      >
        <div ref={list} className="timeline">
          {task.parent && (
            <button className="quiet parent-link" onClick={() => nav(task.parent!.id)}>
              <GitFork />
              {tr(
                '{0} · 返回{1}',
                task.parent.mode === 'delegate'
                  ? tr('只读查证')
                  : task.parent.mode === 'aside'
                    ? tr('侧聊')
                    : task.parent.mode === 'edit'
                      ? tr('编辑分支')
                      : tr('独立分支'),
                home.tasks.find((t) => t.id === task.parent?.id)?.title ?? tr('原任务'),
              )}
            </button>
          )}
          {task.legacy && (
            <div className="import-note">
              {tr(
                '{0}继续工作会创建独立分支。原件和工作目录需要重新关联。',
                task.legacy.partial ? tr('仅导入可读取的部分历史。') : tr('已导入旧版可见历史。'),
              )}
            </div>
          )}
          {task.goal && (
            <button className="goal-strip" onClick={() => modal('goal')}>
              <Flag />
              <span>{task.goal.text}</span>
              <small>
                {
                  {
                    active: tr('进行中'),
                    review: task.goal.progress?.result === 'ready' ? tr('待验收') : tr('待复核'),
                    met: tr('已验收'),
                    stopped: tr('已停止'),
                  }[task.goal.state]
                }{' '}
                · {task.goal.attempts}/{task.goal.limit}
              </small>
              <ChevronRight />
            </button>
          )}
          {before && (
            <button className="quiet older" disabled={pending} onClick={more}>
              <ChevronUp />
              {pending ? tr('正在读取…') : tr('加载较早的消息')}
            </button>
          )}
          {rows.map((turn) => (
            <Exchange
              key={turn.id}
              turn={turn}
              resources={resources}
              artifacts={originals.get(turn.id) ?? []}
            />
          ))}
          {!rows.length && (
            <p className="muted">
              {task.legacy ? tr('没有导入对话正文。') : tr('可以在这里继续工作。')}
            </p>
          )}
          <FollowUps />
          <NextAction turn={rows.at(-1)} />
          {item!.effects.map((effect) => (
            <Reconcile effect={effect} key={effect.id} />
          ))}
          {/^(mcp|acp):/.test(task.origin) && owner && (
            <p className="muted">
              {tr('此任务与 ')}
              {task.origin.split(':')[0]?.toUpperCase()}
              {tr(' 客户端「{0}」共享。独立分支默认不共享。', task.origin.slice(4))}
            </p>
          )}
          {owner && (task.origin === 'feishu' || task.origin === 'telegram') && (
            <p className="muted">
              {tr('此工作来自{0}。', task.origin === 'feishu' ? tr('飞书') : ' Telegram')}
            </p>
          )}
        </div>
      </div>
      {away && <ScrollEnd port={port} />}
      {!!queue.length && (
        <div className="queue">
          <small>
            {task.paused ? tr('已暂停，请选择要继续发送的消息') : tr('等待发送')} · {queue.length}
          </small>
          {queue.map((turn) => (
            <QueueRow
              key={turn.id}
              turn={turn}
              files={turn.files.map((id) => resources.get(id)).filter((f) => !!f)}
            />
          ))}
        </div>
      )}
    </section>
  )
}
