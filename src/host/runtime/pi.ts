import { guideHints } from '../sharing.ts'
import { amendment, amendmentInstructions } from './amendment.ts'
import { savingMethod, trialTools } from '../method-changes.ts'
import { compareUpdates } from './changes.ts'
import { awaitingEvidence } from '../files/prerequisites.ts'
import { continuation, waitKey, prepareText } from './preparation.ts'
import { canTryNamedPage } from './pages.ts'
import { likelyNumbers } from './computations.ts'
import { originalIntent, withinRefresh } from '../files/original-target.ts'
import { observe as track } from '../diagnostics.ts'
import { difference, meter } from './accounting.ts'
import { join } from 'node:path'
import {
  Harness,
  createRegistry,
  LiveDoc,
  UsageDoc,
  type UserInput,
  type ToolRegistration,
  type ConversationView,
  type LiveState,
  type Conversation,
  type SubmissionId,
} from '@earendil-works/pi-durable'
import { compareMethods } from './comparison.ts'
import { windowTools } from './windows.ts'
import { readerTools, requested, mayResearch, active as researching } from './research.ts'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import type { Turn, Pulse } from '../../protocol/views.ts'
import { check } from '../errors.ts'
import { digest } from '../store.ts'
import type { Job, Work, Completion } from '../work.ts'
import {
  handleOf,
  ctx,
  ensureConversation,
  decision,
  questionId,
  admissions,
  binding,
} from './bindings.ts'
import { modelWait } from './progress.ts'
import { modelRef } from './models.ts'
import { decisionReply, wantsRecords, decisionGap, tableRead } from './judgments.ts'
import { asksToRemember, offerPreference } from '../preferences.ts'
import { explainFailure } from './ollama.ts'
import { workspaceExtension, type Permission } from './hooks.ts'
import { finishAnswer, incomplete, replyLimit, replyText, textOf, visible } from './answer.ts'
import { deliveryTarget } from '../../protocol/delivery.ts'
import { maxRounds } from './retrieval.ts'
import {
  combinedUsage,
  inconclusive,
  prepareReview,
  instructionsForReview,
  reviewResult,
} from './review.ts'

export type PiOptions = {
  tools?: ToolRegistration[]
  enabled?: (name: string, job: Job) => boolean
  focusedConnector?: (job: Job) => { batch: boolean } | undefined
  permission?: Permission
  input?: (turn: Turn) => UserInput | Promise<UserInput>
  instructions?: (job: Job) => string
}
const reasons: Record<string, string> = {
  no_model: '所选模型当前不可用',
  aborted: '运行已停止',
  turn_limit: '本轮已达到工具调用上限',
  interrupted: '生成中断，请确认后重试',
  restart_limit: '恢复次数已达上限',
  nothing_to_answer: '没有待回答的输入',
}
export type Live = Extract<Pulse, { type: 'live' }>

/** Exactly one of these exists in the writing host. Only active turns attach a watch. */
export async function piRuntime(work: Work, options: PiOptions, show: (live: Live) => void) {
  const registry = createRegistry()
  // The editor can already have a newer requirement than the one frozen by Pi.
  // Attribute partials to the generation that actually saw the revision.
  const revisions = new Map<string, { generation: number; revision: number }>()
  const { available, extension } = workspaceExtension(
    work,
    options.tools ?? [],
    options.permission,
    (job, generation, revision) => {
      revisions.set(job.taskId, { generation, revision })
    },
  )
  registry.install(extension)
  const h = await Harness.open(
    await openNodeSqliteStorage(join(work.db.root, 'runtime.sqlite')),
    {
      models: work.catalog.models,
      registry,
      settings: {
        afterFailedRun: 'withdraw',
        retry: { enabled: true, maxRetries: 1, baseDelayMs: 500, maxAgentDelayMs: 15000 },
        compaction: { enabled: true, reserveTokens: 3072, keepRecentTokens: 6500, backgroundTokens: 0 },
        stream: { maxRetries: 0, timeoutMs: 180000 },
        progress: { partialIntervalMs: 45 },
        restartLimit: 3,
      },
    },
    ctx,
  )
  let closing = false

  async function admit(job: Job, turn: Turn, c: Conversation) {
    const requestId = handleOf(job)
    const old = await h.snapshot(admissions, requestId, ctx)
    if (old?.id) return { id: old.id, resumed: true }
    if (turn.status === 'stopping') return
    const plan = work.db.require('plans', turn.id)
    const instructions = [
      plan.instructions,
      turn.model.startsWith('ollama/') &&
      !turn.reversal &&
      (turn.files.length || work.db.require('tasks', turn.taskId).roots.length)
        ? '同页只读一次。缺依据先补查新线索，确有阻碍再说明。'
        : '',
      plan.windowId
        ? '本轮用户已选定一个受托窗口。用 inspect_window 查看，act_on_window 操作并读回；需要用户处理时使用 handoff_window。'
        : '',
      plan.method?.guide ? guideHints(work, turn, plan.method) : undefined,
      options.instructions?.(job),
    ]
      .filter(Boolean)
      .join('\n\n')
    const content = turn.answerRepair
      ? finishAnswer(turn)
      : ((await options.input?.(turn)) ?? turn.text)
    const previous =
      job.attempt > 1
        ? await h.snapshot(admissions, handleOf({ ...job, attempt: job.attempt - 1 }), ctx)
        : undefined
    const prior = previous?.id ? await (await h.submission(previous.id, ctx))?.status(ctx) : undefined
    // Only the original input has an entry. Every subsequent continuation still
    // owns that same input, even after several user-initiated retries.
    const resume = prior?.status === 'unanswered' && (prior.type === 'continue' || !!prior.entry)
    const task = work.db.require('tasks', job.taskId)
    const hasFiles =
      turn.files.length ||
      task.roots.length ||
      work.db.list('links', 'AND parent=? LIMIT 1', turn.taskId).length
    const intent = turn.text
    const readOnly =
      /(?:仅|只)(?:需|要)?(?:查|读|看|答|说|告诉|回答|回复)|不要(?:写|修改|生成)|read.only|answer only/iu.test(
        intent,
      )
    const writing =
      /(?:副本|改稿|另存|交付|输出|生成|保存|新建|创建|draft|copy|deliver|export|save|create)/iu.test(
        intent.replace(
          /(?:不要|无需|不用|禁止|不必)\s*(?:再|另)?(?:生成|输出|保存|更新|新建|交付|写入|创建|修改)(?:副本|改稿)?/gu,
          '',
        ),
      )
    const tabular =
      !!hasFiles &&
      (turn.files.some((id) => /\.(csv|tsv|xlsx)$/i.test(work.db.require('resources', id).name)) ||
        turn.required === 'workbook' ||
        /表格|汇总|统计|分组|均值|平均|合计|xlsx|csv|excel|workbook|table|aggregate|sum\b|average/i.test(
          turn.text,
        ))
    const editingVideo = /剪辑|短片|视频|片段|镜头|[第换]\S{0,5}段|video|clip|footage|montage/i.test(
      turn.text,
    )
    const manageAssistants =
      plan.authorized &&
      (/(助手|智能体|助理|专员|assistant|\bagents?\b)/i.test(turn.text) ||
        (/(改名|重命名|修改|换个|改成|工作说明|职责|更名|调整|rename|update)/i.test(turn.text) &&
          work.db
            .list('turns', "AND parent=? AND state='done' ORDER BY seq DESC LIMIT 2", job.taskId)
            .some((t) => t.assistants?.length || t.steps.some((s) => s.name === 'find_assistants'))))
    const registered = available.filter((t) => {
      if ((turn.methodTrial || turn.example) && !trialTools.has(t.name)) return false
      if (plan.reader && !readerTools.has(t.name)) return false
      if (windowTools.has(t.name)) return !!plan.windowId
      if (t.name === 'find_methods')
        return (
          plan.authorized &&
          !plan.reader &&
          !turn.method &&
          !!work.db.list('methods', "AND parent=? AND state='on' LIMIT 1", task.agentId).length
        )
      if (t.name === 'delegate_research') return mayResearch(work, turn)
      if (t.name === 'save_assistant' || t.name === 'find_assistants') return !!manageAssistants
      if (t.name === 'remember_preference' && (!plan.authorized || !offerPreference(turn))) return false
      if (t.name === 'save_method' && (!plan.authorized || !savingMethod(work.db, turn))) return false
      return options.enabled?.(t.name, job) ?? true
    })
    const focus = turn.model.startsWith('ollama/') ? options.focusedConnector?.(job) : undefined
    const focused = !!turn.originals?.length || !!turn.skill
    const records = !!hasFiles && wantsRecords(work.db, turn)
    const planRequest =
      /(?:计划|定时|提醒|监控|监听|盯住|盯着|每天|每周|每月|每隔|每个工作日|自动|到时|^(?:请|帮我|请在|在)?(?:明早|明天)|remind|alarm|timer|schedule|cron|every (?:day|week|month))/iu.test(
        intent,
      )
    const designRequest =
      turn.required === 'design' ||
      /海报|照片|图片|图层|配图|绘图|设计稿|poster|image|photo|design/iu.test(intent)
    const offered = registered.filter((tool) => {
      if (turn.methodTrial && !hasFiles && tool.name === 'read_material') return false
      if (turn.reversal) return tool.name === 'recall' || tool.name === 'read_material'
      if (!withinRefresh(turn, tool.name)) return false
      if (tool.name === 'delegate_research') return requested(turn)
      if (tool.name === 'try_page') return canTryNamedPage(work, turn)
      if (tool.name === 'compare_states') return compareUpdates(turn)
      if (tool.name === 'check_delivery') return awaitingEvidence(turn)
      if (tool.name === 'use_document') return false
      if (tool.name === 'compare_lists') return false
      if (tool.name === 'calculate') return likelyNumbers(turn)
      if (tool.name === 'record_decisions')
        return !compareUpdates(turn) && records && tableRead(work.db, turn)
      if (tool.name === 'plan_once' || tool.name === 'plan_recurring') return planRequest
      if (tool.name === 'create_poster') return designRequest
      if (
        tool.name === 'write_document' &&
        !turn.required &&
        !turn.expected &&
        !turn.originals &&
        !turn.method &&
        !turn.skill &&
        !turn.goal &&
        !writing &&
        (readOnly || records)
      )
        return false
      // A named connector is likely to need discovery followed by a call.
      // Keep the tool definitions stable across those two local generations.
      if (focus && (tool.name === 'mcp_call' || (tool.name === 'mcp_read_many' && focus.batch)))
        return true
      if (tool.deferred) return false
      // Local tool templates often guess a version on a cold conversation.
      // Keep the execution handler registered for replay. Only advertise it
      // once there is a tool definition the model could actually have read.
      if (tool.name === 'mcp_call' && turn.model.startsWith('ollama/'))
        return work.db
          .list('turns', "AND parent=? AND state='done' ORDER BY seq DESC LIMIT 3", job.taskId)
          .some((t) => t.steps.some((s) => s.name === 'mcp_catalog' && s.status === 'done'))
      if (tool.name === 'replace_photo')
        return (
          !!hasFiles &&
          (turn.required === 'design' ||
            /海报|照片|图片|图层|换图|poster|image|photo/i.test(turn.text)) &&
          !!work.db.list(
            'artifacts',
            "AND parent=? AND json_extract(body,'$.kind')='design' LIMIT 1",
            job.taskId,
          ).length
        )
      if (tool.name === 'create_cut' || tool.name === 'replace_clip')
        return !!hasFiles && (editingVideo || turn.required === 'cut')
      if (tool.name === 'edit_document')
        return (
          !!turn.originals?.length ||
          !!work.db.list(
            'artifacts',
            "AND parent=? AND json_extract(body,'$.kind') IN ('text','markdown') LIMIT 1",
            job.taskId,
          ).length
        )
      if (tool.name === 'report_progress') return !!turn.goal
      if (tool.name === 'workspace_files' || tool.name === 'search_workspace')
        return task.roots.length > 0
      if (tool.name === 'select_rows')
        return (
          !focused &&
          !turn.prerequisite &&
          tabular &&
          (turn.files.length > 0 || /\.([ct]sv)\b/i.test(intent))
        )
      if (tool.name === 'analyze_table' || tool.name === 'summarize_table')
        return (
          tabular &&
          ((!focused && !records && (!readOnly || turn.files.length > 0)) ||
            turn.required === 'workbook')
        )
      if (tool.name === 'fill_pdf')
        return (
          !!hasFiles &&
          (turn.required === 'pdf' ||
            turn.files.some((id) => work.db.require('resources', id).mime === 'application/pdf') ||
            /pdf|填写|表单|填表/i.test(turn.text))
        )
      // read_material remains available for files added while the model
      // is running. The first read unlocks format-specific tools.
      if (tool.name === 'respond_notes')
        return !!work.db.list(
          'artifacts',
          "AND parent=? AND json_array_length(body,'$.notes')>0 LIMIT 1",
          job.taskId,
        ).length
      if (tool.name === 'recall')
        return !!work.db.list('turns', "AND parent=? AND state='done' LIMIT 1", job.taskId).length
      return true
    })
    await c.configure(
      {
        model: modelRef(turn.model),
        instructions,
        tools: registered,
        modelTools: offered,
        maxTurns: maxRounds,
      },
      ctx,
    )
    if (work.current(job)?.status === 'stopping') return
    return admitInput(job, c, content, resume)
  }

  async function admitInput(job: Job, c: Conversation, content: UserInput, resume = false) {
    const requestId = handleOf(job)
    // A continuation appends no user entry. Record the pre-existing tail so a
    // cancelled retry that produced nothing cannot inherit an earlier draft.
    const previousEntry = resume ? (await c.entries({}, 1, undefined, ctx)).items[0]?.id : undefined
    // The work inbox can be acknowledged before Pi receives the input. Replay rejoins by requestId.
    // The submission and its lookup key commit together, including a crash during the first reply.
    return h.commit(async (tx) => {
      const slot = await tx.doc(admissions, requestId, null)
      if (slot.id) return { id: slot.id, resumed: true }
      const b = await tx.doc(binding, c.id)
      const start = meter(await tx.doc(UsageDoc, c.id))
      const id = await c.admit(
        tx,
        resume
          ? { type: 'continue', requestId }
          : { type: 'input', content, requestId, whenBusy: 'reject' },
      )
      if (previousEntry !== undefined) slot.previousEntry = previousEntry
      slot.baseline = start
      if (job.reviewer && typeof content === 'string') slot.reviewInput = digest(content)
      Object.assign(b, job)
      slot.id = id
      return { id, resumed: false }
    }, ctx)
  }
  const controls = new Map<string, () => void>()
  async function watchTurn(
    job: Job,
    c: Conversation,
    id: SubmissionId,
    resumed: boolean,
  ): Promise<Completion | undefined> {
    const handle = await h.submission(id, ctx)
    check(handle, 'missing_submission', '没有找到已接收的输入')
    const watch = await c.watch(ctx, { min: 2, max: 8 })
    let last = ''
    let lastStep: string | undefined
    let lastRevision: number | undefined
    let waiting: Live['modelWait']
    let sawText = false
    let presentingRecords = false
    const initial = work.current(job)
    // A short receipt must not stream as saved while confirmation is missing.
    const awaitingReceipt = !!initial && (asksToRemember(initial) || !!originalIntent(initial))
    let observedTask: number | undefined
    let pending = false
    let listening = true
    let controlling: Promise<void> | undefined
    const control = async () => {
      while (pending && listening && !closing) {
        pending = false
        const state = await h.snapshot(LiveDoc, c.id, ctx)
        if (!state?.run?.inputs.includes(id)) continue
        const current = work.current(job)
        if (!current) continue
        // Capture the exact Pi task from this run. Never abort a conversation after an await.
        if (current.status === 'stopping') {
          await h.abortTask(state.run.taskId, ctx)
          continue
        }
        if (state.run.yield) {
          const answer = continuation(current)
          const child = state.run.yield.tasks[0]
          if (answer && child !== undefined) await h.signal(child, decision, waitKey, { answer }, ctx)
        }
        for (const slot of state.tools ?? []) {
          if (slot.status !== 'sleeping' || slot.taskId === undefined) continue
          const key = questionId(job, slot.taskId)
          const rows = current.delegations?.filter((d) => d.group === key)
          const question = current.requests.find((q) => q.id === key && q.revision === current.revision)
          const answer =
            rows?.length && rows.every((d) => !researching(d))
              ? '查证已返回'
              : (question?.answer ?? (question?.preparation ? prepareText(question) : undefined))
          if (answer) await h.signal(slot.taskId, decision, key, { answer }, ctx)
        }
      }
    }
    function wake() {
      if (!listening || closing) return
      pending = true
      if (controlling) return
      controlling = control()
        .catch((error) => {
          if (!closing) console.error('Pi control', error)
        })
        .finally(() => {
          controlling = undefined
          if (pending) wake()
        })
    }
    function observe(view: ConversationView) {
      const live = view.docs['pi.live'] as LiveState | undefined
      if (!live?.run?.inputs.includes(id)) return
      if (job.reviewer) {
        // Never stream raw verdict JSON as the author's answer.
        if (observedTask !== live.run.taskId) wake()
        observedTask = live.run.taskId
        return
      }
      if (
        observedTask !== live.run.taskId ||
        lastStep === 'record_decisions' ||
        lastStep === 'compare_states'
      ) {
        const active = work.current(job)
        presentingRecords = !!active?.judgments || !!active?.changes?.final
      }
      const text = presentingRecords || awaitingReceipt ? '' : textOf(live.generation?.message)
      const step = live.tools?.find((s) => s.status !== 'done')?.name
      if (!sawText && text) {
        sawText = true
        track(work.db, job, { kind: 'text', via: resumed ? 'recovered' : 'stream' })
      }
      const wait =
        text || step
          ? undefined
          : modelWait(live, observedTask === live.run.taskId ? waiting : undefined)
      const current = revisions.get(job.taskId)
      const revision = current?.generation === live.run.taskId ? current.revision : undefined
      if (last !== text || step !== lastStep || wait !== waiting || revision !== lastRevision) {
        lastRevision = revision
        last = text
        lastStep = step
        waiting = wait
        show({ type: 'live', ...job, text, step, modelWait: wait, revision })
      }
      if (
        live.run.yield ||
        live.tools?.some((s) => s.status === 'sleeping') ||
        observedTask !== live.run.taskId
      )
        wake()
      observedTask = live.run.taskId
    }
    controls.set(job.taskId, wake)
    try {
      observe(watch.value)
      watch.start(async (call) => {
        if (call.kind === 'value') observe(call.value)
      })
      wake()
      h.resume()
      const result = await handle.wait(ctx)
      if (closing) return
      const admission = await h.snapshot(admissions, handleOf(job), ctx)
      const usage = difference(meter(await h.snapshot(UsageDoc, c.id, ctx)), admission?.baseline)
      if (result.status !== 'done' || !result.answer) {
        const reason = result.reason ?? 'unknown'
        const start = result.entry ?? admission?.previousEntry
        // Pi converts its committed partial into an aborted assistant entry before
        // settling. The watcher may have gone away with the preceding process.
        if (reason === 'aborted' && start !== undefined) {
          const tail = (await c.entries({ minEntryId: start }, 1, undefined, ctx)).items[0]
          if (tail && tail.id !== start) {
            const partial = tail.model?.find((m) => m.role === 'assistant')
            if (!awaitingReceipt && partial?.stopReason === 'aborted') last = textOf(partial) || last
          }
        }
        const detail = typeof result.detail === 'string' ? result.detail.slice(0, 500) : ''
        return {
          status: reason === 'aborted' ? 'stopped' : 'failed',
          reply: last || work.current(job)?.reply || '',
          usage,
          error: reasons[reason] || explainFailure(detail) || '模型没有返回可用结果 (' + reason + ')',
        }
      }
      const entry = await h.commit((tx) => tx.entry(result.answer!), ctx)
      const answer = entry?.model?.find((m) => m.role === 'assistant')
      check(answer, 'missing_answer', '本轮没有可显示的回答')
      if (job.reviewer)
        return {
          status: answer.stopReason === 'stop' ? 'done' : 'failed',
          reply: textOf(answer),
          usage,
        }
      const turn = work.current(job)
      const decisions = turn && decisionReply(turn)
      if (decisions && turn) {
        const gap = decisionGap(work.db, turn)
        if (gap)
          work.progress(job, (current) => {
            current.decisionGap = gap
          })
        return { status: 'done', reply: decisions, usage }
      }
      const reply = replyText(answer, turn, work.db)
      const problem = turn && incomplete(answer, turn, work.db)
      if (problem && turn && !deliveryTarget(turn)) {
        return {
          status: 'failed',
          reply: visible(reply) ? reply : turn.reply,
          usage,
          error:
            problem === 'outsideList'
              ? '答复仍列出了差异以外的编号，已保留草稿。'
              : problem === 'overLimit'
                ? '答复仍超过 ' + replyLimit(turn) + ' 字，已保留草稿。'
                : problem === 'length' || turn.answerRepair?.reason === 'length'
                  ? '答复因长度限制被截断。可以根据已有结果继续生成。'
                  : '模型没有返回可见正文。可以根据已有结果继续生成。',
        }
      }
      if (!sawText && reply)
        track(work.db, job, { kind: 'text', via: resumed ? 'recovered' : 'result' })
      return { status: 'done', reply, usage }
    } finally {
      controls.delete(job.taskId)
      revisions.delete(job.taskId)
      listening = false
      await controlling
      await watch.stop()
    }
  }

  // Author, evaluator, correction and recheck have independent idempotent
  // admissions. The last three can only produce text, never invoke tools.
  async function isolated(
    job: Job,
    model: ReturnType<typeof modelRef>,
    instructions: string,
    input: string,
  ): Promise<Completion | undefined> {
    if (closing) return
    const id = handleOf(job)
    const c = await ensureConversation(work.db, h, id)
    const old = await h.snapshot(admissions, id, ctx)
    if (!old?.id) {
      await c.configure({ model, instructions, tools: [], modelTools: [], maxTurns: 1 }, ctx)
      if (work.current(job)?.status === 'stopping') return { status: 'stopped', reply: '' }
    }
    const slot = old?.id ? { id: old.id, resumed: true } : await admitInput(job, c, input)
    const result = await watchTurn(job, c, slot.id, slot.resumed)
    if (result && result.status !== 'stopped' && old?.id && old.reviewInput !== digest(input))
      return {
        status: 'failed',
        reply: '',
        usage: result.usage,
        error: '恢复后复核材料发生变化，请重新核对。',
      }
    return result
  }

  async function review(job: Job, draft: Completion): Promise<Completion | undefined> {
    const turn = work.current(job)
    if (!turn?.review || draft.status !== 'done') return draft
    if (turn.changedSkill || awaitingEvidence(turn)) return { ...draft, review: undefined }
    const reviewer: Job = {
      ...job,
      reviewer: true,
      ...(turn.amendment ? { phase: 'recheck' as const } : {}),
    }
    const id = handleOf(reviewer)
    if (turn.status === 'stopping') {
      const slot = await h.snapshot(admissions, id, ctx)
      if (slot?.id) {
        const c = await ensureConversation(work.db, h, id)
        await watchTurn(reviewer, c, slot.id, true)
      }
      return { ...draft, status: 'stopped' }
    }
    if (turn.correction?.state === 'received')
      return { ...draft, review: inconclusive('初稿尚未采用最后一次补充要求。') }
    work.progress(job, (row) => {
      row.review = { status: 'checking' }
      row.reply = draft.reply
    })
    try {
      const model = modelRef(turn.model)
      const limit = work.catalog.models.getModel(model.provider, model.modelId)?.contextWindow ?? 8192
      const packet = await prepareReview(work.db, turn, draft.reply, limit)
      if ('status' in packet) return { ...draft, review: packet }
      reviewer.reviewCount = packet.questions.length
      if (turn.amendment) {
        const file = work.db.require('artifacts', turn.amendment.artifactId)
        if (file.version !== turn.amendment.to)
          return { ...draft, review: inconclusive('复核时文件已变化，请核对最新一版。') }
      }
      const verdict = await isolated(
        reviewer,
        model,
        instructionsForReview(reviewer.reviewCount),
        packet.input,
      )
      if (!verdict) return
      let usage = combinedUsage(draft.usage, verdict.usage)
      if (verdict.status === 'stopped') return { ...draft, usage, status: 'stopped' }
      const report =
        verdict.status === 'done'
          ? reviewResult(work.db, packet, verdict.reply)
          : inconclusive(verdict.error ?? '复核模型没有返回完整结果，未执行任何新操作。')
      const correction = amendment(work, turn, packet, report)
      if (correction) {
        const adjusted = await isolated(
          { ...job, reviewer: true, phase: 'amend' },
          model,
          amendmentInstructions,
          correction.input,
        )
        if (!adjusted) return
        usage = combinedUsage(usage, adjusted.usage)
        if (adjusted.status === 'stopped') return { ...draft, usage, status: 'stopped' }
        if (adjusted.status === 'done') {
          try {
            const saved = correction.save(job, adjusted.reply, usage)
            if (saved?.amendment)
              return review(job, { status: 'done', usage: saved.usage, reply: saved.reply })
          } catch {
            // A malformed or non-unique correction cannot erase the first finding.
          }
        }
      }
      return { ...draft, usage, review: report }
    } catch {
      if (closing) return
      return { ...draft, review: inconclusive('未能读取原件或完成复核，已保留已有结果。') }
    }
  }

  return {
    async run(job: Job): Promise<Completion | undefined> {
      const turn = work.current(job)
      if (!turn) return
      if (turn.experiment)
        return compareMethods(work, turn, (phase, instructions, input) =>
          isolated({ ...job, reviewer: true, phase }, modelRef(turn.model), instructions, input),
        )
      // An atomic save may have committed immediately before a restart.
      if (turn.amendment && turn.review?.status === 'checking')
        return review(job, { status: 'done', reply: turn.reply, usage: turn.usage })
      const c = await ensureConversation(work.db, h, job.taskId)
      const admitted = await admit(job, turn, c)
      if (!admitted?.id) {
        return { status: 'stopped', reply: '' }
      }
      track(work.db, job, { kind: 'joined', resumed: admitted.resumed })
      const draft = await watchTurn(job, c, admitted.id, admitted.resumed)
      if (!draft || closing) return
      return review(job, draft)
    },
    wake(taskId: string) {
      controls.get(taskId)?.()
    },
    async close() {
      closing = true
      await h.close(ctx)
    },
  }
}
