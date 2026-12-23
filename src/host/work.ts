import { describe as describeEnglish } from '../protocol/tables-english.ts'
import { draftDeclarations, checkPrepared } from './files/prepared.ts'
import {
  inspectReversal,
  selectReversal,
  reconcileReversals,
  reversalReply,
} from './files/reversals.ts'
import { independentDraft, registerPrerequisite } from './files/prerequisites.ts'
import { PageTrials } from './page-trials.ts'
import { invocation, offerMethod, chooseMethod, methodQuestion } from './methods.ts'
import { refreshContext } from './project-context.ts'
import { type Analysis, describe, recipeInput, recipeProblem } from '../protocol/analysis.ts'
import { deliveryTarget, deliverables } from '../protocol/delivery.ts'
import { correctionsOf, turnFiles, currentDelegations } from '../protocol/revisions.ts'
import { resolveAnswer, refreshQuestion, questionContext } from './questions.ts'
import { publicSources, firstSources, unlink } from './references.ts'
import { origin, record, checkpoint, ref, toolName } from './diagnostics.ts'
import { commandSchema, type Action, type ActionOf, type Receipt } from '../protocol/commands.ts'
import { editDocument } from './files/edit-document.ts'
import { adjustWorkbook } from './files/workbook-edit.ts'
import type { Task, Turn, Usage, Request, Step, Schedule, Method } from '../protocol/views.ts'
import { envelope } from '../protocol/envelope.ts'
import { decide, experiment, learn, autoCompare } from './learning.ts'
import { Store, key, localOwner, type Actor } from './store.ts'
import { resolveModel, type Catalog } from './runtime/models.ts'
import { check, WorkError } from './errors.ts'
import { seedAgent, currentAgent, freezePlan, changeAgent, selectedMethod } from './agents.ts'
import {
  changeSchedule,
  nextTime,
  scheduleInput,
  saveSchedule,
  settleSchedule,
  needsReconciliation,
  unavailable,
} from './schedules.ts'
import { itemPage, queueHead, pendingFiles } from './queries.ts'
import { editPoster } from './files/posters.ts'
import { stash } from './files/resources.ts'
import { editArtifact, linkFile, undoArtifact } from './files/artifacts.ts'
import { liveGap, rememberLocations } from './files/locations.ts'
import { autoTitle, usesLocalTool } from '../protocol/shortcuts.ts'
import { goalAction, goalStarted, goalMessage, goalFinished } from './goals.ts'
import { editCut } from './files/cuts.ts'
import { approveRequest } from './connect.ts'
import {
  originalKey,
  registerOriginals,
  unconfirmedOriginal,
  checkOriginal,
  checkDrafts,
  syncOriginals,
  includeOriginals,
} from './files/original-target.ts'
import { registerOutputs, syncOutputs, includeOutputs, affectedOutputs } from './files/expectations.ts'
import { verifyDelivery } from './files/verify.ts'
import type { Publication } from '../protocol/views.ts'
import {
  refreshOriginal,
  acceptCopy,
  previewOriginal,
  requestOriginal,
  requestOriginalGroup,
} from './files/original.ts'
import { exampleRun, importMethod, checkExample, prepareGuide } from './sharing.ts'
import { requestRecall } from './files/recall.ts'
import { requestPublication } from './files/publications.ts'
import {
  type ChannelService,
  inputProblem,
  manageDelivery,
  readyRoute,
  watchReply,
} from './channels.ts'
import { beginRun, endRun } from './usage.ts'
import { tableGaps } from './runtime/table-check.ts'
import { fileWithoutCaption, visible, receiptOnly } from './runtime/answer.ts'
import {
  actionStatus,
  needsFollowUp,
  classify,
  outcomeStatus,
  actionReceipt,
} from '../protocol/outcome.ts'
import { associate, checkParent } from './continuation.ts'
import { offerSkill, chooseSkill } from './extensions/choose.ts'
import { receiptsFor } from './extensions/effects.ts'
import { branch, archive } from './branches.ts'
import { includeFollowUps, recordPendingEffects, updateFollowUp } from './follow-ups.ts'
import { unfinishedTrail } from './runtime/evidence.ts'
import { WindowHub } from './windows.ts'
import { stopDelegates } from './runtime/research.ts'

type Submit = ActionOf<'task.start' | 'task.send'>
export type Completion = {
  status: 'done' | 'failed' | 'stopped'
  reply: string
  steps?: Step[]
  error?: string
  usage?: Usage
  workspace?: Turn['workspace']
  review?: Turn['review']
  experiment?: Turn['experiment']
}
export type Job = {
  taskId: string
  turnId: string
  attempt: number
  reviewer?: true
  phase?: 'amend' | 'recheck' | 'suggest' | 'previous' | 'proposed'
  reviewCount?: number
}
export function sameJob(turn: Turn, job: Job) {
  return turn.taskId === job.taskId && turn.id === job.turnId && turn.attempt === job.attempt
}

/** The inbox accepts and holds editable follow-ups. Only the selected turn reaches Durable. */
export class Work {
  readonly windows = new WindowHub()
  readonly trials = new PageTrials()
  channel?: ChannelService
  readonly db: Store
  readonly catalog: Catalog
  extensions: import('../protocol/views.ts').Extension[] = []
  readonly skills = new Map<string, { version: string; name: string; programs?: string[] }>()
  private readonly recovering: Set<string>
  readonly source: ReturnType<typeof publicSources>
  constructor(db: Store, catalog: Catalog, reader?: import('./github-source.ts').PublicReader) {
    this.source = publicSources(db, reader)
    this.db = db
    this.catalog = catalog
    seedAgent(db)
    this.recovering = new Set(this.active().map((job) => job.turnId))
  }
  async execute(actor: Actor, raw: unknown, recheck: () => void) {
    const kind = (raw as { action?: { kind?: unknown } } | null)?.action?.kind
    if (kind === 'source.read') return this.source(actor, commandSchema.parse(raw), recheck)
    if (kind === 'office.export' || kind === 'office.save' || kind === 'pdf.fill')
      return editDocument(this.db, actor, commandSchema.parse(raw), recheck)
    if (kind === 'workbook.adjust')
      return adjustWorkbook(this.db, actor, commandSchema.parse(raw), recheck)
    return this.dispatch(actor, raw)
  }
  dispatch(actor: Actor, command: unknown, record?: (receipt: Receipt) => void) {
    return this.db.dispatch(actor, command, (action) => {
      const result = this.apply(actor, action)
      record?.(result)
      return result
    })
  }
  item(taskId: string, before?: number, limit?: number) {
    return itemPage(this.db, taskId, before, limit)
  }

  private apply(actor: Actor, a: Action): Receipt {
    const db = this.db
    switch (a.kind) {
      case 'method.import':
      case 'method.bind':
        check(actor.access === 'owner', 'forbidden', '请在主机上导入或映射方法。', 403)
        return importMethod(this, a)
      case 'method.decide':
        check(actor.access === 'owner', 'forbidden', '请在主机上确认方法改动。', 403)
        return decide(this, a)
      case 'method.compare': {
        check(actor.access === 'owner', 'forbidden', '请在主机上比较方法。', 403)
        const { source, lesson, current, data } = experiment(this, a)
        const receipt = this.submit(
          actor,
          {
            kind: 'task.start',
            agentId: current.agentId,
            model: source.model,
            text: '用另一份材料比较「' + current.name + '」修改前后的实际结果。',
            title: ('方法比较 · ' + current.name).slice(0, 120),
          },
          false,
          undefined,
          { experiment: data },
        )
        lesson.comparison = { taskId: receipt.taskId, turnId: receipt.turnId }
        db.turn(source)
        return receipt
      }
      case 'method.example': {
        check(actor.access === 'owner', 'forbidden', '请在主机试用公开样例。', 403)
        const { input, example } = exampleRun(this, a)
        return this.submit(actor, input, false, undefined, { example })
      }
      case 'source.read':
        throw new WorkError('async_command', '请通过来源查询接口读取')
      case 'source.detach':
        check(actor.access === 'owner', 'forbidden', '请在主机上解除关联', 403)
        return unlink(db, a)
      case 'agent.configure':
      case 'agent.preference':
      case 'agent.save':
      case 'agent.archive':
      case 'method.save':
        check(actor.access === 'owner', 'forbidden', '请在主机上管理助手和方法', 403)
        return changeAgent(db, this.catalog, a)
      case 'channel.set':
      case 'delivery.review':
        check(actor.access === 'owner', 'forbidden', '请在主机管理渠道', 403)
        return manageDelivery(db, a, this.channel)
      case 'schedule.save':
      case 'schedule.remove':
        check(actor.access === 'owner', 'forbidden', '请在主机上管理计划', 403)
        if (a.kind === 'schedule.save' && a.routeId && a.enabled)
          readyRoute(db, a.routeId, this.channel)
        return changeSchedule(db, this.catalog, a)
      case 'schedule.run':
        check(actor.access === 'owner', 'forbidden', '请在主机上执行计划', 403)
        return this.launchSchedule(db.require('schedules', a.scheduleId), Date.now(), true)
      case 'table.analyze': {
        const file = db.require('resources', a.source)
        check(/\.(csv|tsv|xlsx)$/i.test(file.name), 'wrong_table', '请选择表格', 422)
        const english = a.outputLanguage === 'en'
        const title = english ? 'Analyze “' + file.name + '”' : '统计「' + file.name + '」'
        const input = {
          text: title + '\n' + (english ? describeEnglish : describe)(a.spec),
          files: [file.id],
          required: 'workbook' as const,
        }
        if (a.taskId)
          check(
            db.require('tasks', a.taskId).agentId === a.agentId,
            'changed_agent',
            '请在原任务中继续',
          )
        return this.submit(
          actor,
          a.taskId
            ? { kind: 'task.send', taskId: a.taskId, whenBusy: 'reject', ...input }
            : {
                kind: 'task.start',
                agentId: a.agentId,
                title: title.slice(0, 120),
                ...input,
              },
          false,
          a.spec,
          { outputLanguage: a.outputLanguage },
        )
      }
      case 'task.start':
      case 'task.send':
        return this.submit(actor, a)
    }
    const task = db.require('tasks', a.taskId)
    const taskId = task.id
    if (task.parent?.mode === 'delegate')
      check(
        ['run.stop', 'request.respond', 'task.branch', 'task.update'].includes(a.kind),
        'reader_only',
        '只读查证已关联主任务。请在主任务继续或分叉。',
      )
    if (a.kind === 'task.update') {
      if (a.archived !== undefined) archive(db, task, a.archived)
      if (a.model) task.model = resolveModel(this.catalog, a.model).id
      if (a.title !== undefined) task.title = a.title
      if (a.pinned !== undefined) task.pinned = a.pinned
      db.task(task)
      return { taskId }
    }
    if (a.kind === 'task.branch') return branch(db, task, a, this.catalog.preferred)
    check(!task.legacy, 'imported', '请先从旧记录分叉，保留原始副本')
    check(!task.archived, 'archived', '请先恢复已归档的任务')
    if (a.kind === 'followup.update' || a.kind === 'followup.event') {
      check(actor.access === 'owner', 'forbidden', '请在主机上管理续办。', 403)
      const row = updateFollowUp(db, task, a)
      if (!row) return { taskId }
      if (a.kind === 'followup.update' && a.operation === 'continue') {
        const original = db.require('turns', row.turnId)
        const receipt = this.submit(actor, {
          kind: 'task.send',
          taskId,
          model: original.model,
          whenBusy: 'reject',
          text:
            '继续处理「' +
            row.target +
            '」。本轮附件是服务恢复后刚查回的原单，直接按原要求答复，不必再查。不要重复提交。',
          files: [row.proof!.id],
        })
        const next = db.require('turns', receipt.turnId!)
        next.followUp = row.id
        db.turn(next)
        return receipt
      }
      this.refreshFollowUp(task)
      return { taskId, turnId: row.turnId, entityId: row.id, revision: row.revision }
    }
    if (a.kind === 'task.roots') {
      check(actor.access === 'owner', 'forbidden', '请从主机更改工作目录', 403)
      check(!task.active && !queueHead(db, task), 'busy', '请先完成当前工作与排队消息')
      check(a.revision === (task.rootsRevision ?? 0), 'stale_roots', '工作目录已更新，请重新选择')
      task.roots = [...new Set(a.roots)]
      task.roots.forEach((id) => db.require('roots', id))
      task.rootsRevision = a.revision + 1
      db.task(task)
      return { taskId, revision: task.rootsRevision }
    }
    if (a.kind === 'artifact.recall') {
      check(actor.access === 'owner', 'forbidden', '请从主机收回副本', 403)
      return requestRecall(db, a)
    }
    if (a.kind === 'artifact.publish') {
      check(actor.access === 'owner', 'forbidden', '请从主机保存文件', 403)
      return requestPublication(db, a)
    }
    if (a.kind === 'task.rerun') {
      const previous = db.require('turns', a.turnId)
      check(
        previous.taskId === taskId && previous.status === 'done' && !previous.legacy,
        'bad_turn',
        '请从已完成的对话重新开始',
      )
      const copy = branch(
        db,
        task,
        {
          kind: 'task.branch',
          taskId,
          mode: 'fork',
          title: ('编辑 · ' + autoTitle(a.text, task.title)).slice(0, 128),
        },
        this.catalog.preferred,
        a.turnId,
      )
      return this.submit(actor, {
        kind: 'task.send',
        taskId: copy.taskId,
        text: a.text,
        model: a.model ?? previous.model,
        files: a.files ?? previous.files,
        windowId: a.windowId,
        methodId: a.methodId,
        methodRevision: a.methodRevision,
        skill: a.skill,
        required: a.required,
        originalId: a.originalId,
        think: a.think ?? previous.think,
        review: a.review ?? !!previous.review,
      })
    }
    if (a.kind === 'goal.set' || a.kind === 'goal.close' || a.kind === 'goal.continue') {
      const start = goalAction(db, task, a)
      if (
        a.kind === 'goal.close' &&
        !task.active &&
        task.outcome?.remaining.some((r) => r.kind === 'goal')
      ) {
        const last = db.list(
          'turns',
          "AND parent=? AND state='done' ORDER BY seq DESC LIMIT 1",
          taskId,
        )[0]
        if (last?.goal?.id === a.goalId) this.publishOutcome(task, last)
      }
      db.task(task)
      const receipt =
        start && a.kind !== 'goal.close'
          ? this.submit(
              actor,
              {
                kind: 'task.send',
                taskId,
                text: goalMessage(db, task, a.kind === 'goal.continue' ? a.text : undefined),
                whenBusy: 'reject',
              },
              a.automatic,
            )
          : { taskId }
      const current = db.require('tasks', taskId).goal!
      return { ...receipt, entityId: current.id, revision: current.revision }
    }
    if (a.kind === 'cut.export') {
      const project = db.require('artifacts', a.artifactId)
      const edition = project.editions.find((e) => e.version === a.version)
      check(
        edition && project.kind === 'cut' && project.taskId === taskId,
        'missing_edition',
        '请检查所选短片工程版本',
      )
      const receipt = this.submit(actor, {
        kind: 'task.send',
        taskId,
        model: 'workbench',
        text: '/导出短片 第 ' + a.version + ' 版',
        files: [edition.resource.id],
        whenBusy: 'reject',
      })
      const updated = db.require('tasks', taskId)
      db.task({ ...updated, model: task.model })
      return receipt
    }
    if (a.kind === 'office.export' || a.kind === 'office.save' || a.kind === 'pdf.fill')
      throw new WorkError('async_command', '文档操作需通过文档处理器完成')
    if (a.kind === 'workbook.adjust') throw new WorkError('async_command', '复算需通过文档处理器完成')
    if (a.kind === 'cut.edit') return editCut(db, a)
    if (a.kind === 'artifact.edit' && db.require('artifacts', a.artifactId).kind === 'design')
      return editPoster(db, a)
    if (a.kind === 'artifact.edit' || a.kind === 'artifact.note' || a.kind === 'artifact.resolve') {
      const saved = editArtifact(db, a)
      // Long-running inputs keep the original prompt. Carry references only,
      // so the next generation observes resolutions and version changes too.
      if (a.kind !== 'artifact.edit' && task.active) {
        const live = db.require('turns', task.active)
        const noteId = a.kind === 'artifact.note' ? saved.entityId : a.noteId
        if (noteId && (live.status === 'waiting' || live.status === 'running')) {
          live.noteUpdates = [
            ...(live.noteUpdates ?? []).filter((n) => n.noteId !== noteId),
            { artifactId: a.artifactId, noteId },
          ].slice(-16)
          db.turn(live)
        }
      }
      return saved
    }
    const turn = db.require('turns', a.turnId)
    check(turn.taskId === taskId, 'wrong_task', '消息不属于当前任务')
    const turnId = turn.id
    if (
      a.kind === 'run.stop' ||
      a.kind === 'run.revise' ||
      a.kind === 'run.retry' ||
      a.kind === 'request.respond' ||
      a.kind === 'request.prepare' ||
      a.kind === 'method.try'
    ) {
      check((a.attempt ?? 1) === turn.attempt, 'wrong_attempt', '运行已更新，请确认当前工作')
    }
    switch (a.kind) {
      case 'review.retry': {
        checkParent(db, taskId, turnId)
        const open = turn.review?.items?.filter((x) => x.status !== 'passed')
        check(open?.length && turn.finished, 'no_questions', '没有需要补查的项目。')
        const questions = open.map((x) => x.question)
        const receipt = this.submit(actor, {
          kind: 'task.send',
          taskId,
          continueFrom: turnId,
          review: true,
          whenBusy: 'reject',
          model: turn.model,
          text:
            '本轮只补查以下未通过的问题，逐项引用依据。忽略之前的其他交付要求，禁止写入或重新执行操作。\n' +
            questions.map((q, i) => i + 1 + '. ' + q).join('\n'),
        })
        const next = db.require('turns', receipt.turnId!)
        delete next.prerequisite
        next.reviewScope = questions
        db.turn(next)
        const plan = db.require('plans', next.id)
        plan.reader = true
        db.put('plans', plan, taskId)
        return receipt
      }
      case 'original.refresh': {
        check(actor.access === 'owner', 'forbidden', '请在主机上重新读取目录原件。', 403)
        const update = refreshOriginal(db, task, turn, a)
        return this.submit(
          actor,
          { kind: 'task.send', taskId, whenBusy: 'reject', ...update },
          false,
          undefined,
          { refreshOf: { turnId, path: db.require('resources', update.originalId).path! } },
        )
      }
      case 'original.commitGroup':
      case 'original.commit':
      case 'original.accept': {
        check(actor.access === 'owner', 'forbidden', '请在主机上核对目录原件。', 403)
        if (a.kind === 'original.commitGroup') return requestOriginalGroup(db, task, turn, a)
        if (a.kind === 'original.commit') return requestOriginal(db, task, turn, a)
        acceptCopy(db, task, turn, a)
        this.refreshDelivery(task, turn)
        return { taskId, turnId }
      }
      case 'artifact.undo': {
        check(!task.active && turn.finished, 'busy', '请等待当前工作结束后再撤销')
        return undoArtifact(db, a, turn)
      }
      case 'target.dismiss': {
        check(
          actor.access === 'owner' &&
            !task.active &&
            (turn.status === 'done' || turn.status === 'failed') &&
            task.outcome?.remaining.some(
              (r) =>
                (r.kind === 'edit' || r.kind === 'output') &&
                r.reference === a.reference &&
                (!r.turnId || r.turnId === turn.id),
            ),
          'missing_target',
          '请在主机上刷新后核对这项工作。',
        )
        const original = turn.originals?.find((o) => (o.source?.id ?? o.pendingId) === a.reference)
        const expected = turn.expected?.find((f) => f.id === a.reference)
        if (original) {
          const path = original.source?.path ?? original.path
          if (path) {
            const target = db.get(
              'editTargets',
              originalKey(task.id, original.source?.rootId ?? original.rootId ?? '', path),
            )
            check(target?.turnId === turn.id, 'missing_target', '这份原件已有新进展，请查看当前待办。')
          }
          check(
            original.stage === 'missing' ||
              (original.stage === 'draft' && original.publication?.state !== 'writing') ||
              original.stage === 'undone',
            'stale_preview',
            '原件状态已更新。',
          )
          original.stage = 'cancelled'
        } else {
          check(
            expected?.state === 'pending' && db.get('outputTargets', a.reference)?.turnId === turnId,
            'missing_target',
            '待办已更新。',
          )
          expected.state = 'cancelled'
          db.put('outputTargets', { id: a.reference, turnId, target: expected }, turn.taskId, 'closed')
        }
        this.refreshDelivery(task, turn)
        return { taskId, turnId }
      }
      case 'check.dismiss': {
        check(
          turn.status === 'done' &&
            !task.active &&
            task.outcome?.remaining.some((r) => r.kind === 'check' && r.reference === a.reference),
          'missing_check',
          '待办已更新。',
        )
        const current = db.list(
          'turns',
          "AND parent=? AND state NOT IN ('queued','removed') ORDER BY seq DESC LIMIT 1",
          taskId,
        )[0]
        const row = turn.blocked?.find(
          (b) => !b.dismissed && b.revision === turn.revision && b.fingerprint === a.reference,
        )
        check(current?.id === turnId && row, 'missing_check', '请在最新结果中核对此待办。')
        row.dismissed = true
        this.publishOutcome(task, turn)
        db.task(task)
        return { taskId, turnId }
      }
      case 'effect.resolve': {
        check(actor.access === 'owner', 'forbidden', '仅主机所有者可以核对操作', 403)
        const effect = db.require('effects', a.effectId)
        check(
          effect.taskId === taskId &&
            effect.turnId === turnId &&
            (effect.state === 'unknown' || effect.state === 'queued'),
          'already_settled',
          '操作不需要核对或仍在执行中',
        )
        db.put(
          'effects',
          { ...effect, state: a.outcome, result: a.evidence, manual: true, updated: Date.now() },
          turnId,
          a.outcome,
        )
        if (turn.actions) {
          turn.actions = receiptsFor(db, turn)
          turn.outcome = classify(turn, task, !!turn.verified)
          db.turn(turn)
        }
        if ((task.status === 'unconfirmed' || task.status === 'pending') && !task.active) {
          const latest = db.list(
            'turns',
            "AND parent=? AND state='done' ORDER BY seq DESC LIMIT 1",
            taskId,
          )[0]
          if (latest) this.publishOutcome(task, latest)
          db.task(task)
        }
        return { taskId, turnId, entityId: effect.id }
      }
      case 'queue.hold':
      case 'queue.remove':
      case 'queue.edit':
      case 'queue.send': {
        check(turn.status === 'queued', 'not_queued', '此消息已离开队列')
        if (a.revision !== undefined)
          check(turn.revision === a.revision, 'changed', '另一处刚刚修改了排队消息，请核对后再试')
        if (a.kind === 'queue.hold') {
          // A held head stops promotion across ALL clients. A disconnect leaves
          // a visible hold that the user can resume explicitly from any client.
          turn.held = a.held
          turn.revision++
        } else if (a.kind === 'queue.edit') {
          const files = [...new Set(a.files ?? turn.files)]
          const chosen = turn.selectedModel ?? turn.model
          const admitted = db.require('plans', turn.id)
          let method = admitted.method
          if (
            (admitted.namedMethod || !method) &&
            !turn.skill &&
            !turn.schedule &&
            !admitted.reader &&
            (actor.access === 'owner' || actor.device)
          ) {
            const named = invocation(db, task.agentId, a.text)
            if (named.length || admitted.namedMethod) {
              method = named.length === 1 ? named[0] : undefined
              const next = freezePlan(
                db,
                turn.id,
                currentAgent(db, task.agentId),
                method?.id,
                admitted.authorized,
                method?.revision,
              )
              offerMethod(next, named)
              db.put('plans', { ...admitted, ...next }, taskId)
              if (method) turn.method = { id: method.id, name: method.name, revision: method.revision }
              else delete turn.method
            }
          }
          const required = a.required === undefined ? turn.required : (a.required ?? undefined)
          turn.model = this.executionModel(chosen, a.text, files, !!turn.skill, method, required)
          turn.selectedModel = chosen === turn.model ? undefined : chosen
          this.attachments(turn.model, a.text, files)
          turn.text = a.text
          turn.required = required ?? (method?.recipe && recipeInput(a.text) ? 'workbook' : undefined)
          turn.files = files
          if (turn.originalId && !files.includes(turn.originalId)) delete turn.originalId
          delete turn.held
          turn.revision++
        } else if (a.kind === 'queue.remove') {
          check(!turn.held, 'editing', '这条消息正在编辑，请先结束编辑')
          turn.status = 'removed'
          db.turn(turn)
          if (!queueHead(db, task)) task.paused = false
        } else {
          check(!turn.held, 'editing', '这条消息正在编辑，请先结束编辑')
          check(!task.active, 'busy', '请先停止当前工作')
          currentAgent(db, task.agentId)
          resolveModel(this.catalog, turn.model)
          this.activate(task, turn)
          task.paused = false
        }
        break
      }
      case 'run.retry': {
        check(
          !db.get('plans', turnId)?.windowId,
          'window_expired',
          '请在新消息中重新附上目标窗口，先核对上次操作。',
        )
        check(
          !needsFollowUp(turn),
          'review_complete',
          '请根据复核意见补充新消息，避免重新执行已完成的步骤。',
        )
        check(
          !task.active && !turn.legacy && ['failed', 'stopped'].includes(turn.status),
          'cannot_retry',
          '只能重试未完成的工作',
        )
        const latest = db.list(
          'turns',
          "AND parent=? AND state NOT IN ('queued','removed') ORDER BY seq DESC LIMIT 1",
          taskId,
        )[0]
        check(latest?.id === turn.id, 'not_latest', '请从最近一次失败的消息重试')
        check(
          !db.list('effects', "AND parent=? AND state IN ('issued','unknown','queued') LIMIT 1", turnId)
            .length,
          'verify_first',
          '需要先核对上次操作',
        )
        currentAgent(db, task.agentId)
        check(
          !turn.experiment || !a.model || a.model === turn.model,
          'changed_model',
          '请用原模型比较两版。',
        )
        const chosen = a.model ?? turn.selectedModel ?? turn.model
        turn.model = turn.analysis
          ? 'workbench'
          : this.executionModel(
              chosen,
              turn.text,
              turn.files,
              !!turn.skill,
              turn.method ? db.require('plans', turn.id).method : undefined,
              turn.required,
            )
        turn.selectedModel = turn.model === chosen ? undefined : chosen
        check(
          !turn.review || turn.model !== 'workbench',
          'review_needs_model',
          '独立复核需要对话模型。',
        )
        this.attachments(turn.model, turn.text, turnFiles(turn))
        if (turn.correction) {
          check(turn.model !== 'workbench', 'local_control', '有补充要求的任务需要使用对话模型重试')
          // Admission may rejoin the unanswered original input. Reapply only
          // the temporary instructions, with the same file numbers.
          for (const change of correctionsOf(turn)) change.state = 'received'
        } else turn.revision = 0
        turn.attempt++
        if (turn.review) turn.review = { status: 'requested' }
        if (!turn.answerRepair) turn.reply = ''
        delete turn.error
        delete turn.finished
        delete turn.recovery
        delete turn.mounted
        delete turn.changes
        delete turn.judgments
        delete turn.calculations
        delete turn.calculationGap
        delete turn.amendment
        delete turn.tableChecks
        delete turn.tableGaps
        delete turn.tableRepair
        delete turn.answerGap
        delete turn.pagePlan
        delete turn.pageFailures
        delete turn.calculationRepair
        delete turn.proposalRepair
        delete turn.proposalGap
        delete turn.decisionGap
        delete turn.decisionRepair
        delete turn.methodGap
        delete turn.methodRepair
        delete turn.preferenceRepair
        delete turn.preferenceGap
        delete turn.currentRepair
        delete turn.lookupRepair
        delete turn.workspace
        delete turn.blocked
        delete turn.sample
        delete turn.originals
        delete turn.copies
        delete turn.verified
        delete turn.repair
        delete turn.usage
        if (!turn.answerRepair) {
          // A retry gets fresh permissions. A person's prior answers still belong to the task.
          turn.requests = turn.requests.filter((q) => q.responses?.length && q.answer)
          turn.steps = []
          delete turn.inlineText
          delete turn.changedSkill
          delete turn.stalled
          delete turn.synthesis
          delete turn.revisedAfterStep
        }
        this.activate(task, turn)
        settleSchedule(db, task, turn)
        break
      }
      case 'run.stop':
        check(
          task.active === turnId && ['running', 'waiting', 'stopping'].includes(turn.status),
          'not_current',
          '此轮已经结束，请确认当前工作',
        )
        stopDelegates(db, turn)
        turn.status = 'stopping'
        task.paused = true
        break
      case 'run.revise': {
        check(!turn.experiment, 'comparing', '比较中两边要用相同的材料，请完成后再换样本。')
        check(
          turn.review?.status !== 'checking',
          'reviewing',
          '初稿已完成，复核期间请把补充要求作为新消息发送。',
        )
        check(
          task.active === turnId && turn.status === 'running',
          'too_late',
          '这次修正已赶不上当前轮，请另发消息',
        )
        check(turn.revision === a.revision, 'conflict', '其他设备刚刚修改了要求，请刷新后再试')
        const files = [...new Set(a.files)]
        check(turn.model !== 'workbench', 'local_control', '本地工具不支持改口，请另发消息')
        const changingTarget = a.required !== undefined && a.required !== (turn.required ?? null)
        if (a.finishReading)
          check(
            !files.length && !changingTarget && !deliveryTarget(turn),
            'output_pending',
            '请先处理指定文件或新增资料。',
          )
        check(
          a.text.trim() || files.length || changingTarget || a.finishReading,
          'empty',
          '请输入内容、添加资料或更改交付文件',
          400,
        )
        const all = [...new Set([...turnFiles(turn), ...files])]
        check(all.length <= 24, 'too_many', '每轮合计最多 24 份资料，请分批提交')
        const history = correctionsOf(turn)
        const text =
          a.text.trim() ||
          (a.finishReading
            ? '结束检索，仅根据已有资料回答，标出未核实的部分。'
            : files.length
              ? '请以补充的资料为准'
              : a.required
                ? '请改为交付' + deliverables[a.required].label
                : '取消指定交付文件')
        check(
          history.reduce((n, c) => n + c.text.length, text.length) <= 64000,
          'too_long',
          '本轮补充要求过长，请加入下一轮',
        )
        this.attachments(turn.model, text, all)
        // Supplemental files belong to this turn. Do not add them to
        // the task-wide library or offer them in subsequent prompts.
        stopDelegates(db, turn)
        if (history.length) turn.previousCorrections = history
        turn.revision++
        if (turn.goal) delete turn.goal.progress
        delete turn.answerRepair
        delete turn.changes
        delete turn.judgments
        delete turn.calculations
        delete turn.calculationGap
        delete turn.amendment
        delete turn.tableChecks
        delete turn.tableGaps
        delete turn.tableRepair
        delete turn.answerGap
        delete turn.pagePlan
        delete turn.pageFailures
        delete turn.calculationRepair
        delete turn.proposalRepair
        delete turn.proposalGap
        delete turn.decisionGap
        delete turn.decisionRepair
        delete turn.methodGap
        delete turn.methodRepair
        delete turn.preferenceRepair
        delete turn.preferenceGap
        delete turn.changedSkill
        delete turn.stalled
        delete turn.synthesis
        if (a.finishReading) {
          const reads = turn.steps.filter(
            (s) =>
              s.status === 'done' &&
              [
                'read_material',
                'workspace_files',
                'search_workspace',
                'research_page',
                'recall',
              ].includes(s.name),
          ).length
          turn.synthesis = { reason: 'requested', reads, batches: 0 }
        }
        turn.revisedAfterStep = turn.steps.length
        delete turn.sample
        delete turn.rejectedFormat
        delete turn.originals
        delete turn.copies
        if (changingTarget) turn.required = a.required ?? undefined
        turn.correction = {
          ...(changingTarget ? { required: a.required } : {}),
          revision: turn.revision,
          text,
          files,
          state: 'received',
        }
        selectReversal(db, task, turn)
        if (!turn.reversal) {
          registerOriginals(db, task, turn)
          registerOutputs(db, turn, true)
        } else delete turn.expected
        registerPrerequisite(db, turn)
        break
      }
      case 'method.try':
      case 'request.prepare':
      case 'request.respond': {
        const request = turn.requests.find((q) => q.id === a.requestId)
        check(
          task.active === turnId &&
            turn.status === 'waiting' &&
            request &&
            !request.answer &&
            request.revision === turn.revision &&
            request.revision === a.revision,
          'not_current',
          '当前问题已经处理或已失效',
        )
        if (a.kind === 'method.try') {
          const proposal = request.methodChange
          check(actor.access === 'owner' && proposal, 'forbidden', '请在主机试用本次方法。', 403)
          const pending = proposal.trialTaskId && db.get('tasks', proposal.trialTaskId)
          check(!pending || !pending.active, 'busy', '已经有一次试用正在进行。')
          const saved = this.submit(
            actor,
            {
              kind: 'task.start',
              agentId: task.agentId,
              model: turn.model,
              files: a.files,
              text: a.text,
              title: ('试用 · ' + proposal.draft.name).slice(0, 128),
            },
            false,
            undefined,
            { methodTrial: { taskId, turnId, requestId: request.id, name: proposal.draft.name } },
          )
          proposal.trialTaskId = saved.taskId
          db.turn(turn)
          return saved
        }
        if (a.kind === 'request.prepare') {
          const plan = db.require('plans', turn.id)
          const history = request.preparation?.history ?? []
          check(
            request.kind === 'question' &&
              !request.forwarded &&
              !request.selection &&
              !request.methodSelection &&
              !request.originalSelection &&
              !request.handoff &&
              !request.verification &&
              !request.windowRevision &&
              !request.program &&
              !plan.reader &&
              turn.model !== 'workbench' &&
              (request.yielded || turn.steps.some((s) => s.name === 'ask_user')) &&
              (!request.preparation || request.preparation.parked) &&
              history.length < 6 &&
              !turn.synthesis,
            'already_preparing',
            '这个问题暂时不能继续准备，请先答复。',
          )
          const drafts = draftDeclarations(a.text, a.prepareFiles)
          check(
            !turn.prerequisite || !drafts?.some((d) => !independentDraft(turn, d.name)),
            'awaiting_evidence',
            '还有交付前提，只能提前准备原要求中单独指定的草稿。',
          )
          request.preparation = {
            goal: a.text,
            history: [
              ...history,
              {
                goal: a.text,
                user: true,
                start: turn.steps.length,
                drafts,
              },
            ],
          }
          break
        }
        if (request.kind !== 'question') {
          request.decidedBy = approveRequest(db, actor, request)
          check(
            typeof a.answer === 'string' && request.options.includes(a.answer),
            'invalid_answer',
            '请选择有效选项',
          )
        }
        if (request.forwarded) {
          const source = request.forwarded
          check(
            db.require('tasks', source.taskId).parent?.at === turn.id,
            'not_current',
            '查证工作已有变化',
          )
          this.apply(actor, { kind: 'request.respond', ...source, answer: a.answer })
        }
        request.answer = resolveAnswer(request, a.answer)
        if (request.originalSelection) {
          registerOriginals(db, task, turn)
          registerOutputs(db, turn)
          registerPrerequisite(db, turn)
        } else if (request.methodSelection) {
          chooseMethod(db, turn, task.agentId, request.answer)
          if (request.answer !== '取消运行')
            prepareGuide(this, db.require('plans', turn.id).method, turn)
          registerPrerequisite(db, turn)
        } else if (
          request.kind === 'question' &&
          !request.handoff &&
          !request.selection &&
          !request.windowRevision
        ) {
          request.responses = typeof a.answer === 'string' ? [[a.answer]] : a.answer
          request.answeredAt = Date.now()
          refreshQuestion(db, turn, request)
          checkPrepared(db, turn, request)
        }
        chooseSkill(this, turn, request, request.answer)
        if (turn.requests.every((q) => q.answer)) {
          turn.status = 'running'
          task.status = 'running'
        }
        break
      }
    }
    db.turn(turn)
    db.task(task)
    return { taskId, turnId, revision: turn.revision }
  }

  private executionModel(
    selected: string,
    text: string,
    files: string[],
    skill: boolean,
    method?: Method,
    required?: Turn['required'],
  ) {
    if (method?.recipe) {
      const issue = recipeProblem(
        text,
        files.map((id) => this.db.require('resources', id).name),
        selected === 'workbench',
        required,
      )
      check(!issue, 'bad_table_method', issue, 422)
      if (recipeInput(text)) return 'workbench'
    }
    if (
      !method &&
      !skill &&
      usesLocalTool(
        text,
        files.map((id) => this.db.require('resources', id)),
      )
    )
      return 'workbench'
    return resolveModel(this.catalog, selected).id
  }
  private attachments(modelId: string, text: string, files: string[]) {
    check(text.trim() || files.length, 'empty', '请输入内容或添加资料', 400)
    const refs = files.map((id) => this.db.require('resources', id))
    const images = refs.filter((f) => f.mime.startsWith('image/'))
    if (images.length && modelId !== 'workbench') {
      check(resolveModel(this.catalog, modelId).vision, 'no_images', '请使用能查看图片的模型', 422)
      check(
        images.reduce((bytes, image) => bytes + image.size, 0) <= 14000000,
        'image_limit',
        '本轮图片合计超过 14 MB，请分批提交',
        413,
      )
    }
    return refs
  }

  delegate(
    job: Job,
    group: string,
    items: { assistantId?: string; question: string; files: string[]; scoped: boolean }[],
  ) {
    const db = this.db
    const parent = db.require('tasks', job.taskId)
    const rows: NonNullable<Turn['delegations']> = []
    this.progress(job, (turn) => {
      check(
        !db.require('plans', turn.id).reader &&
          turn.correction?.state !== 'received' &&
          items.length <= 4 &&
          currentDelegations(turn).length + items.length <= 4,
        'research_limit',
        '请核对当前委派要求',
      )
      for (const item of items) {
        const agent = currentAgent(db, item.assistantId ?? parent.agentId)
        const child = this.submit(
          { subject: 'research', access: 'control', origin: 'research' },
          {
            kind: 'task.start',
            agentId: agent.id,
            model: item.assistantId ? (agent.model ?? turn.model) : turn.model,
            title: ('查证 · ' + item.question).slice(0, 110),
            text: (item.scoped ? '独立查证，仅以分配的原件为依据。' : '独立查证。') + item.question,
            files: item.files,
          },
        )
        const task = db.require('tasks', child.taskId)
        const plan = db.require('plans', child.turnId)
        check(
          db.require('turns', child.turnId).model !== 'workbench',
          'model_required',
          '查证助手需要对话模型。',
        )
        // A reader assigned explicit files gets their immutable snapshots.
        // Only an open-ended assignment needs to explore the parent's roots.
        task.roots = item.scoped ? [] : parent.roots
        task.parent = { id: parent.id, at: turn.id, mode: 'delegate' }
        plan.reader = true
        db.put('plans', plan, task.id)
        db.task(task)
        rows.push({
          group,
          taskId: task.id,
          turnId: child.turnId,
          assistant: agent.name,
          revision: turn.revision,
          attempt: turn.attempt,
          question: item.question,
          state: 'running',
          sources: [],
        })
      }
      turn.delegations = [...(turn.delegations ?? []), ...rows]
    })
    return rows
  }
  private submit(
    actor: Actor,
    a: Submit,
    automatic = false,
    analysis?: Analysis,
    context: Pick<
      Turn,
      'schedule' | 'refreshOf' | 'methodTrial' | 'example' | 'experiment' | 'outputLanguage'
    > = {},
  ) {
    const db = this.db
    const existing = a.kind === 'task.send' ? db.require('tasks', a.taskId) : undefined
    check(existing?.parent?.mode !== 'delegate', 'reader_only', '请在主任务中继续。')
    if (a.kind === 'task.send' && a.continueFrom) checkParent(db, a.taskId, a.continueFrom)
    check(!existing?.legacy, 'imported', '请先从旧记录分叉，保留原始副本')
    check(!existing?.archived, 'archived', '请恢复任务后继续')
    const agent = currentAgent(db, a.kind === 'task.start' ? a.agentId : existing!.agentId)
    const selected = a.model ?? existing?.model ?? agent.model ?? this.catalog.preferred
    const files = [...new Set(a.files)]
    const id = key()
    const named =
      !a.methodId &&
      !a.methodRevision &&
      !a.skill &&
      !automatic &&
      !analysis &&
      !context.refreshOf &&
      !context.methodTrial &&
      !context.experiment &&
      (actor.access === 'owner' || !!actor.device) &&
      !a.windowId
        ? invocation(db, agent.id, a.text)
        : []
    const pick = named.length === 1 ? named[0] : undefined
    const plan = freezePlan(
      db,
      id,
      agent,
      a.methodId ?? pick?.id,
      actor.access === 'owner',
      a.methodRevision ?? pick?.revision,
    )
    if (context.schedule?.hit)
      plan.instructions +=
        '\n本轮由对象变化触发。附件是本次命中的 ' +
        context.schedule.hit.count +
        ' 条记录，已经按条件提取。只处理这份变化，不推测其余条目。'
    if (context.experiment) plan.authorized = false
    if (context.example) {
      plan.authorized = false
      plan.instructions += '\n这是一次公开样例试用，仅使用本轮提供的文字和示例附件，不发起外部操作。'
    }
    if (context.methodTrial) {
      const { turnId, requestId } = context.methodTrial
      const trial = db.require('turns', turnId).requests.find((q) => q.id === requestId)!.methodChange!
      plan.authorized = false
      plan.instructions +=
        '\n\n本次是一次独立试用。下文已完整载入方法，方法名不是文件名。' +
        (files.length ? '只使用本次消息和新附件。' : '全部材料都在当前用户消息里，没有外部文件。') +
        '按方法直接给出结果。缺项有默认处理规则时直接采用。不得保存偏好、更新方法或执行外部动作。\n试用方法「' +
        trial.draft.name +
        '」\n' +
        trial.draft.instructions
    }
    if (named.length) offerMethod(plan, named)
    const execution =
      context.methodTrial || context.experiment
        ? selected
        : analysis
          ? 'workbench'
          : this.executionModel(selected, a.text, files, !!a.skill, plan.method, a.required)
    const attachments = this.attachments(execution, a.text, files)
    check(
      !a.review || execution !== 'workbench',
      'review_needs_model',
      '独立复核需要对话模型，请切换模型，或取消本次复核。',
    )
    const roots = a.kind === 'task.start' ? [...new Set(a.roots)] : existing!.roots
    check(
      existing || !roots.length || actor.access === 'owner',
      'forbidden',
      '请在主机上添加工作目录',
      403,
    )
    roots.forEach((id) => db.require('roots', id))
    const now = Date.now()
    const task: Task = existing ?? {
      id: key(),
      created: now,
      updated: now,
      model: selected,
      roots,
      agentId: agent.id,
      title: (a.kind === 'task.start' && a.title) || autoTitle(a.text, attachments[0]?.name ?? ''),
      pinned: false,
      archived: false,
      paused: false,
      status: 'idle',
      origin: actor.origin ?? 'direct',
    }
    const queued = !!task.active || task.paused
    check(
      !queued || a.kind !== 'task.send' || a.whenBusy !== 'reject',
      'busy',
      '当前还有工作在执行或排队',
    )
    if (queued)
      check(
        db.list('turns', "AND parent=? AND state='queued' LIMIT 16", task.id).length < 16,
        'queue_limit',
        '队列已满，请处理待发消息',
      )
    const turn: Turn = {
      id,
      ...context,
      taskId: task.id,
      originalId: a.originalId,
      continueFrom: a.kind === 'task.send' ? a.continueFrom : undefined,
      text: a.text,
      think: a.think,
      review: a.review ? { status: 'requested' } : undefined,
      required:
        a.required ?? (plan.method?.recipe && execution === 'workbench' ? 'workbook' : undefined),
      analysis,
      files,
      model: execution,
      selectedModel: execution === selected ? undefined : selected,
      status: 'queued',
      revision: 0,
      created: now,
      reply: '',
      steps: [],
      requests: [],
      attempt: 1,
    }
    checkOriginal(db, turn)
    if (a.windowId) {
      check(
        actor.access === 'owner' && !queued && execution !== 'workbench',
        'window_not_ready',
        '请在本机选择空闲的对话任务操作窗口。',
      )
      const link = this.windows.info(a.windowId)
      check(
        !this.active().some((j) => db.get('plans', j.turnId)?.windowId === a.windowId),
        'window_active',
        '另一个任务正在使用这个窗口，请先处理或停止该任务。',
      )
      turn.windowLabel = link.label
      check(!link.paused && !link.call, 'window_busy', '请先交回或释放当前窗口')
      plan.windowId = a.windowId
    }
    if (a.skill) {
      check(actor.access === 'owner', 'forbidden', '请在主机上指定本机技能', 403)
      check(
        !a.methodId && execution !== 'workbench',
        'needs_model',
        '请选择对话模型，并且只指定一种方法或技能',
      )
      const skill = this.skills.get(a.skill.id)
      check(skill && skill.version === a.skill.version, 'unknown_skill', '技能已更改或停用，请重新选择')
      turn.skill = { ...a.skill, name: skill.name }
    }
    if (plan.method)
      turn.method = { id: plan.method.id, name: plan.method.name, revision: plan.method.revision }
    db.put('plans', plan, task.id)
    if (plan.method?.guide) prepareGuide(this, plan.method, turn)
    task.updated = now
    task.model = selected
    record(db, turn, { kind: 'received', via: origin(actor), queued }, now)
    if (!queued) this.activate(task, turn, automatic)
    db.task(task)
    db.turn(turn)
    if (!existing) firstSources(db, actor, task.id, files)
    return { taskId: task.id, turnId: id }
  }
  private activate(task: Task, turn: Turn, automatic = false) {
    // Sequence here records admission order. A user may explicitly choose a later
    // queued row first. The pending row is reinserted under the same stable ID.
    if (turn.status === 'queued' && this.db.get('turns', turn.id)) this.db.remove('turns', turn.id)
    for (const id of turn.files) linkFile(this.db, task.id, this.db.require('resources', id))
    turn.status = 'running'
    delete turn.outcome
    delete task.outcome
    task.active = turn.id
    task.status = 'running'
    task.updated = Date.now()
    record(this.db, turn, { kind: 'start', local: turn.model === 'workbench' }, task.updated)
    beginRun(this.db, task, turn)
    if (turn.experiment) return
    goalStarted(task, turn, automatic)
    associate(this.db, turn)
    refreshContext(this.db, task, turn)
    selectReversal(this.db, task, turn)
    rememberLocations(this.db, task, turn)
    const originalChoice = !turn.reversal ? registerOriginals(this.db, task, turn, true) : undefined
    if (!turn.reversal) registerOutputs(this.db, turn)
    registerPrerequisite(this.db, turn)
    const selection = originalChoice ?? methodQuestion(this.db, turn) ?? offerSkill(this, turn)
    if (selection) {
      turn.requests.push(selection)
      task.status = turn.status = 'waiting'
      record(this.db, turn, { kind: 'waiting', reason: selection.kind })
    }
    if (turn.continueFrom) {
      const prior = this.db.get('turns', turn.continueFrom)
      const pending = prior?.blocked?.filter((b) => b.revision === prior.revision && !b.dismissed)
      if (pending?.length)
        turn.blocked = pending.map((b) => ({ ...b, revision: turn.revision, steps: 0, count: 0 }))
    }
  }

  // The platform acknowledgement covers the accepted turn. A slow file
  // transfer belongs to that job and can be stopped from any controller.
  async prepareChannelInput(job: Job, signal: AbortSignal) {
    const db = this.db
    const plan = db.require('plans', job.turnId)
    const channel = plan.channel
    if (!channel?.reference) return
    const route = () => {
      const current = readyRoute(db, channel.id, this.channel)
      check(current.revision === channel.revision, 'route_changed', inputProblem)
      return current
    }
    try {
      const file = await this.channel!.read(route(), channel.reference, signal)
      signal.throwIfAborted()
      route()
      const resource = file && stash(db, file.name, file.bytes)
      this.progress(job, (turn) => {
        if (resource) {
          db.put('resources', resource)
          const files = [...new Set([...turn.files, resource.id])]
          this.attachments(turn.model, turn.text, files)
          turn.files = files
          linkFile(db, turn.taskId, resource)
        }
        // From here onwards, restarts and retries use the same bytes.
        db.put(
          'plans',
          { ...plan, channel: { id: channel.id, revision: channel.revision } },
          job.taskId,
        )
      })
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof WorkError && ['no_images', 'image_limit'].includes(error.code)) throw error
      throw new WorkError('channel_input', inputProblem)
    }
  }
  // Called once before opening the Pi journal. Never re-enqueue a recovered
  // request. Pi rejoins the existing submission and its outstanding signals.
  recoverJobs() {
    const db = this.db
    const active = this.active()
    if (!active.length) return
    db.write(() => {
      for (const job of active) {
        const t = db.require('turns', job.turnId)
        const task = db.get('tasks', job.taskId)
        const selected = task?.active === t.id
        const question = t.requests.some((q) => !q.answer && q.revision === t.revision)
        const plan = db.get('plans', t.id)
        const disconnected = !!plan?.windowId
        if (
          !selected ||
          !task ||
          task.archived ||
          !plan ||
          disconnected ||
          (t.status === 'waiting' && !question)
        ) {
          stopDelegates(db, t)
          if (disconnected) t.actions = receiptsFor(db, t)
          t.status = 'stopped'
          t.error = disconnected
            ? '工作台已重启，临时窗口连接已结束。请先核对上次操作，重新连接后发送新消息。'
            : selected
              ? '恢复条件已改变，请核对最新要求后重新发起。'
              : '本轮已被其他工作取代，不再恢复。'
          t.finished = Date.now()
          delete t.outcome
          if (task) endRun(db, task, t)
          db.turn(t)
          db.remove('workspaces', t.id)
          if (task && selected) {
            delete task.active
            task.paused = !!queueHead(db, task)
            task.status = 'stopped'
            settleSchedule(db, task, t)
            db.task(task)
          }
          continue
        }
        this.recovering.add(t.id)
        const pending = db.list(
          'effects',
          "AND parent=? AND state IN ('issued','queued','unknown') LIMIT 1",
          t.id,
        )
        if (question && t.status !== 'stopping') {
          t.status = 'waiting'
          task.status = 'waiting'
          db.task(task)
        }
        if (t.status !== 'stopping' && t.review?.status !== 'checking') refreshContext(db, task, t)
        t.recovery = {
          refreshed: t.recovery?.refreshed,
          at: Date.now(),
          revision: t.revision,
          attempt: t.attempt,
          mode:
            t.status === 'stopping'
              ? 'stopping'
              : question
                ? 'waiting'
                : pending.length
                  ? 'verify'
                  : t.correction?.state === 'received'
                    ? 'changed'
                    : 'resume',
          completed: t.steps.filter((s) => s.status === 'done').length,
          pending: t.steps
            .filter((s) => s.status === 'running' || s.status === 'waiting')
            .map((s) => s.name)
            .slice(-12),
        }
        db.turn(t)
      }
    })
  }
  active(): Job[] {
    return this.db
      .list('turns', "AND state IN ('waiting','running','stopping')")
      .map((t) => ({ turnId: t.id, taskId: t.taskId, attempt: t.attempt }))
  }
  current(job: Job) {
    const turn = this.db.get('turns', job.turnId)
    return turn &&
      this.db.get('tasks', job.taskId)?.active === turn.id &&
      sameJob(turn, job) &&
      ['running', 'waiting', 'stopping'].includes(turn.status)
      ? turn
      : undefined
  }
  progress(job: Job, update: (turn: Turn) => void) {
    const turn = this.current(job)
    if (!turn || turn.status === 'stopping') return
    const collected = this.db.write(
      () => {
        const previous = turn.status
        const pending = correctionsOf(turn).filter((c) => c.state === 'received')
        const repairing = turn.repair
        const saved = checkpoint(this.db, turn)
        update(turn)
        for (const patch of pending)
          if (patch.state === 'applied') record(this.db, turn, { kind: 'applied' })
        if (turn.repair && turn.repair !== repairing) record(this.db, turn, { kind: 'repair' })
        this.db.turn(turn)
        if (previous !== turn.status) {
          const task = this.db.require('tasks', job.taskId)
          this.db.task({ ...task, status: turn.status === 'waiting' ? 'waiting' : 'running' })
        }
        return saved
      },
      () => job.taskId,
    )
    collected?.()
  }
  ask(job: Job, request: Request) {
    const existing = this.current(job)?.requests.find((q) => q.id === request.id)
    if (existing) return existing
    this.progress(job, (t) => {
      record(this.db, t, { kind: 'waiting', reason: request.kind })
      if (
        request.kind === 'question' &&
        !request.selection &&
        !request.methodSelection &&
        !request.originalSelection &&
        !request.handoff &&
        !request.forwarded &&
        !request.windowRevision &&
        !request.program
      )
        request.basis = questionContext(this.db, t)
      t.requests.push(request)
      t.status = 'waiting'
    })
    return request
  }
  step(job: Job, step: Step) {
    this.progress(job, (t) => {
      const i = t.steps.findIndex((s) => s.id === step.id)
      if (t.steps[i]?.status !== step.status)
        record(this.db, t, {
          kind: 'step',
          tool: toolName(step.name),
          state: step.status,
          reference: ref(step.id),
        })
      const input = step.reading?.resource
      if (input?.path && input.rootId && step.status === 'done') {
        const target = t.originals?.find(
          (o) => o.stage === 'missing' && o.path === input.path && o.rootId === input.rootId,
        )
        if (target) {
          target.source = input
          target.unread = false
        }
      }
      if (i >= 0) t.steps[i] = step
      else t.steps.push(step)
    })
  }
  previewOriginal(taskId: string, turnId: string, id: string) {
    return previewOriginal(
      this.db,
      this.db.require('tasks', taskId),
      this.db.require('turns', turnId),
      id,
    )
  }
  originalSettled(row: Publication) {
    if (!row.original) return
    const { turnId, sourceId, operation } = row.original
    const turn = this.db.require('turns', turnId)
    const target = turn.originals?.find((o) => o.source?.id === sourceId)
    if (!target || target.publication?.id !== row.id) return
    target.publication.state = row.state
    target.publication.message = row.message
    target.publication.code = row.code
    if (row.state === 'saved' || row.state === 'same') {
      target.stage = operation === 'undo' ? 'undone' : row.state === 'same' ? 'matched' : 'applied'
      if (operation === 'apply') delete target.withdrawnBy
      if (target.stage === 'applied') target.installed = row.id
      else delete target.installed
    }
    reconcileReversals(this.db, turn, row)
    this.refreshDelivery(this.db.require('tasks', row.taskId), turn)
  }
  private refreshDelivery(task: Task, turn: Turn) {
    syncOriginals(this.db, turn)
    if (!task.active) task.completionCursor = this.db.cursor + 1
    const latest = this.db.list(
      'turns',
      "AND parent=? AND state NOT IN ('queued','removed') ORDER BY seq DESC LIMIT 1",
      task.id,
    )[0]
    if (latest?.id === turn.id && !task.active) {
      this.publishOutcome(task, turn)
      task.updated = Date.now()
      this.db.task(task)
    } else {
      turn.outcome = classify(
        turn,
        task,
        !!turn.verified || !!turn.originals?.some((o) => o.artifactId),
      )
      this.db.turn(turn)
      if (
        (latest?.status === 'done' || (latest?.status === 'failed' && latest.outcome)) &&
        !task.active
      ) {
        this.refreshFollowUp(task)
        // Report a late file decision on the task, without assigning the change
        // to the intervening answer or overwriting its other outstanding work.
        const files = turn.outcome.originals?.filter((f) =>
          ['accepted', 'applied', 'matched', 'copy'].includes(f.stage),
        )
        if (task.outcome && files?.length) {
          task.outcome = { ...task.outcome, originals: [...files, ...(task.outcome.originals ?? [])] }
          if (task.outcome.state === 'replied') task.outcome.state = 'delivered'
          this.db.task(task)
        }
      }
    }
  }
  refreshFollowUp(task: Task) {
    const last = this.db.list(
      'turns',
      "AND parent=? AND state NOT IN ('queued','removed') ORDER BY seq DESC LIMIT 1",
      task.id,
    )[0]
    if ((last?.status === 'done' || (last?.status === 'failed' && last.outcome)) && !task.active)
      this.publishOutcome(task, last)
    task.updated = Date.now()
    this.db.task(task)
  }
  private publishOutcome(task: Task, turn: Turn) {
    const hasOutput =
      !!turn.verified ||
      !!this.db.list(
        'effects',
        "AND parent=? AND json_extract(body,'$.name')='deliver' LIMIT 1",
        turn.id,
      ).length
    const unresolved = this.db.list(
      'effects',
      "AND state IN ('unknown','issued','queued') AND json_extract(body,'$.taskId')=? AND parent<>?",
      turn.taskId,
      turn.id,
    )
    const outcome = classify(
      { ...turn, actions: [...(turn.actions ?? []), ...unresolved.map(actionReceipt)] },
      task,
      hasOutput,
    )
    includeFollowUps(this.db, task, outcome)
    includeOriginals(this.db, turn, outcome)
    includeOutputs(this.db, turn, outcome)
    if (turn.status === 'failed') {
      // A failure can carry work forward. Recalculating that list must not
      // promote an unverified or interrupted generation to a successful one.
      task.outcome = turn.outcome = outcome.remaining.length ? outcome : undefined
      this.db.turn(turn)
      return outcome
    }
    task.outcome = turn.outcome = outcome
    const external = this.completionStatus(turn)
    task.status = external === 'done' ? outcomeStatus(outcome) : external
    this.db.turn(turn)
    settleSchedule(this.db, task, turn)
    return outcome
  }
  private completionStatus(turn: Turn) {
    const pending = this.db.list(
      'effects',
      "AND state IN ('unknown','issued','queued') AND json_extract(body,'$.taskId')=? ORDER BY state='queued' LIMIT 1",
      turn.taskId,
    )
    return pending.length
      ? pending[0]!.state === 'queued'
        ? 'pending'
        : 'unconfirmed'
      : actionStatus(turn)
  }
  finish(turnId: string, result: Completion, attempt = 1) {
    const db = this.db
    const saved = db.write(
      (commitCursor) => {
        const turn = db.require('turns', turnId)
        const task = db.require('tasks', turn.taskId)
        if (task.active !== turn.id || turn.attempt !== attempt) return
        const stopped = turn.status === 'stopping' || result.status === 'stopped'
        Object.assign(turn, result, {
          status: stopped ? 'stopped' : result.status,
          finished: Date.now(),
        })
        for (const c of correctionsOf(turn)) if (c.state === 'received') c.state = 'missed'
        for (const step of turn.steps)
          if (['running', 'waiting'].includes(step.status)) {
            record(
              db,
              turn,
              { kind: 'step', tool: toolName(step.name), state: 'error', reference: ref(step.id) },
              turn.finished,
            )
            step.status = 'error'
            step.summary = stopped ? '已停止' : '未完成'
          }
        delete task.active
        if (turn.workspace) {
          for (const w of turn.workspace)
            for (const change of w.files)
              for (const captured of [change.patch, change.beforeFile])
                if (captured) {
                  db.put('resources', captured)
                  linkFile(db, task.id, captured, true)
                }
        }
        db.remove('workspaces', turn.id)
        recordPendingEffects(db, turn)
        const actions = receiptsFor(db, turn)
        if (actions.length) turn.actions = actions
        const target =
          deliveryTarget(turn) ??
          (turn.status === 'done' && !visible(turn.reply) ? fileWithoutCaption(db, turn) : undefined)
        verifyDelivery(db, turn, target)
        if (turn.review?.status === 'checking')
          turn.review = {
            status: 'inconclusive',
            reason: stopped ? '复核已停止，已保留初稿。' : '复核未完成，已保留初稿。',
          }
        if (turn.status === 'done' && turn.changedSkill) {
          turn.reply = turn.changedSkill.detail
          delete turn.review
        }
        if (turn.status === 'done' && turn.review && turn.review.status !== 'passed') {
          turn.status = 'failed'
          turn.error =
            turn.review.status === 'contradiction'
              ? '复核发现反例，已保留初稿。'
              : '复核未能确认结果，已保留初稿。'
        }
        if (turn.status === 'done' && !turn.verified && !visible(turn.reply)) {
          turn.status = 'failed'
          turn.error = '没有可见正文或已核验的交付文件。'
        }
        if (turn.status === 'failed') {
          // Keep generated work in the result history, never offer an
          // unfinished draft for installation. A fresh turn must re-read it.
          for (const row of turn.originals ?? [])
            if (row.stage === 'draft') {
              row.stage = 'missing'
              delete row.artifactId
            }
          for (const f of turn.expected ?? []) if (f.state === 'verified') f.state = 'pending'
        }
        if (turn.status === 'done' || turn.status === 'failed') {
          if (turn.reversal && turn.status === 'done') {
            inspectReversal(db, task, turn)
            turn.reply = reversalReply(db, turn)!
          } else if (turn.status === 'done' || turn.originals?.length) checkDrafts(db, task, turn)
          const receipt = unconfirmedOriginal(turn, turn.reply)
          if (receipt) turn.reply = receipt
          const gap = turn.status === 'done' && liveGap(db, turn)
          if (gap) turn.reply = turn.answerGap = gap
          syncOriginals(db, turn, true)
          affectedOutputs(db, turn)
          syncOutputs(db, turn)
        }
        if (turn.status === 'done' || (turn.status === 'failed' && turn.tableChecks?.length)) {
          const gaps = tableGaps(db, turn)
          if (gaps.length) {
            turn.tableGaps = gaps
            if (turn.review?.status === 'passed')
              turn.review = { status: 'inconclusive', reason: gaps[0]!.detail }
            turn.reply =
              '已保存草稿，以下记录仍待核对。\n' +
              gaps.map((g) => g.name + ' 第 ' + g.version + ' 版 · ' + g.detail).join('\n')
          }
        }
        if (turn.status === 'done' && receiptOnly(db, turn, turn.reply))
          turn.answerGap = '文件已保存，答复里还缺你问的数值。'
        if (turn.status === 'done' && turn.example) checkExample(db, turn)
        if (turn.status === 'done') turn.trailGap = unfinishedTrail(db, turn)
        const collected = checkpoint(db, turn)
        record(
          db,
          turn,
          {
            kind: 'end',
            state: turn.status,
            verified: target ? !!turn.verified : undefined,
          },
          turn.finished,
        )
        endRun(db, task, turn)
        task.completionCursor = commitCursor
        task.status =
          turn.status === 'failed' ? 'failed' : stopped ? 'stopped' : this.completionStatus(turn)
        task.updated = Date.now()
        db.turn(turn)
        const next = queueHead(db, task)
        task.paused = !!next && (task.paused || !!next.held || task.status !== 'done')
        const auto = goalFinished(db, task, turn, this.recovering.has(turnId), !!next)
        if (turn.status === 'done') {
          const outcome = this.publishOutcome(task, turn)
          if (!next && !auto) learn(db, task, turn)
          if (next && outcome.state === 'partial') task.paused = true
        } else {
          if (turn.status === 'failed' && pendingFiles(db, task.id)) this.publishOutcome(task, turn)
          settleSchedule(db, task, turn)
        }
        if (next && !task.paused) {
          this.activate(task, next)
          db.turn(next)
        }
        db.task(task)
        if (auto) {
          try {
            this.submit(
              { subject: 'goal', access: 'control', origin: 'goal' },
              { kind: 'task.send', taskId: task.id, text: goalMessage(db, task), whenBusy: 'reject' },
              true,
            )
          } catch (e) {
            if (!(e instanceof WorkError)) throw e
            task.goal!.state = 'review'
            task.goal!.reason = e.message
            this.publishOutcome(task, turn)
            db.task(task)
          }
        }
        return {
          taskId: task.id,
          collected,
          compare: autoCompare(this, turn) ? turn.lesson?.method.revision : undefined,
        }
      },
      (result) => result?.taskId,
    )
    saved?.collected?.()
    this.recovering.delete(turnId)
    if (saved?.compare) {
      // The original delivery has committed. A failed comparison remains optional.
      try {
        this.dispatch(
          localOwner,
          envelope(
            db.identity,
            { kind: 'method.compare', taskId: saved.taskId, turnId, revision: saved.compare },
            'compare-' + turnId,
          ),
        )
      } catch (error) {
        if (!(error instanceof WorkError)) console.error('Could not schedule method comparison', error)
      }
    }
  }

  private launchSchedule(saved: Schedule, time: number, manual = false): Receipt {
    // Do not leak a changed hash or an advanced deadline out of a transaction that rolls back.
    const row = structuredClone(saved)
    const previous = row.last
    const route = row.routeId ? readyRoute(this.db, row.routeId, this.channel) : undefined
    if (manual) selectedMethod(this.db, row.agentId, row.methodId, row.methodRevision)
    const retry = !manual && !!row.retryAt && row.retryAt <= time
    const busy = previous?.state === 'active' || needsReconciliation(this.db, previous)
    if (busy && row.runAt && !row.completed && !manual) {
      // A rescheduled one-shot is consumed on admission, never by a busy tick.
      row.next = time + 90_000
      saveSchedule(this.db, row)
      return { entityId: row.id }
    }
    if (row.runAt && !row.completed) {
      row.completed = true
      row.enabled = false
      row.next = null
      row.revision++
    } else if (!manual && row.cron && row.next && row.next <= time)
      row.next = nextTime(row.cron, row.timezone, time)
    if (busy) {
      check(!manual, 'schedule_busy', '上次执行还在进行或等待回执，请先查看任务。')
      if (row.source && !row.source.watch && previous?.state === 'active')
        scheduleInput(this.db, row, time, false, false)
      delete row.retryAt
      saveSchedule(this.db, row)
      return { entityId: row.id }
    }
    delete row.retryAt
    const input = scheduleInput(this.db, row, time, manual, retry)
    if (!input) {
      if (previous?.state === 'retry') previous.state = 'failed'
      saveSchedule(this.db, row)
      return { entityId: row.id }
    }
    const { files, hit } = input
    const again =
      retry &&
      previous?.state === 'retry' &&
      (hit ? previous.hit?.signature === hit.signature : previous.hash === row.observedHash)
    if (again && previous?.taskId) {
      const last = this.db.get('tasks', previous.taskId)
      if (
        !last ||
        last.archived ||
        last.active ||
        last.status !== 'failed' ||
        this.db.list('turns', 'AND parent=? AND id<>? LIMIT 1', previous.taskId, previous.turnId!)
          .length
      ) {
        previous.state = 'failed'
        saveSchedule(this.db, row)
        return { entityId: row.id }
      }
    }
    const occurrence = again && previous?.occurrence ? previous.occurrence : key()
    const receipt = this.submit(
      { subject: 'scheduler', access: 'control', origin: 'schedule' },
      {
        kind: 'task.start',
        agentId: row.agentId,
        text: row.text,
        files,
        methodId: row.methodId,
        methodRevision: row.methodRevision,
        model: row.model,
        title: row.name,
      },
      false,
      undefined,
      { schedule: { id: row.id, occurrence, retry: again, hit } },
    )
    if (route) watchReply(this.db, route, receipt, !!this.channel?.files(route))
    row.last = {
      time,
      taskId: receipt.taskId,
      turnId: receipt.turnId,
      occurrence,
      hash: row.observedHash,
      hit,
      manual,
      retried: again,
      state: 'active',
    }
    saveSchedule(this.db, row)
    return receipt
  }
  /** A missed period coalesces into a single delivery. Task and next deadline commit together. */
  tick(now = Date.now()) {
    const due = this.db.list(
      'schedules',
      "AND state='on' AND (json_extract(body,'$.next')<=? OR json_extract(body,'$.retryAt')<=?)",
      now,
      now,
    )
    for (const row of due) {
      try {
        this.db.write(
          () => this.launchSchedule(row, now),
          (r) => r.taskId,
        )
      } catch (error) {
        this.db.write(() => unavailable(this.db, row, now, error))
      }
    }
    return due.length
  }
}
