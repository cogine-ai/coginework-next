import { setTimeout as delay } from 'node:timers/promises'
import { type Work, type Job, type Completion } from '../work.ts'
import { WorkError } from '../errors.ts'
import { piRuntime, type Live, type PiOptions } from './pi.ts'
import { windowCapabilities } from './windows.ts'
import { capabilities } from './capabilities.ts'
import { localRun } from './local.ts'
import { plugins } from '../extensions/plugins.ts'
import { extensions } from '../extensions/index.ts'
import { instructions as researchInstructions, projectReader } from './research.ts'
import { startInterval, finishInterval } from '../files/intervals.ts'
import { refreshReads } from './refresh.ts'
import { localTools } from './models.ts'

type Options = PiOptions & { plugins?: string[] }
const instances = new WeakSet<Work['db']>()
export async function openRuntime(work: Work, options: Options = {}) {
  if (instances.has(work.db)) throw new WorkError('runtime_active', '工作空间已有运行时。')
  instances.add(work.db)
  try {
    work.recoverJobs()
    for (const job of work.active()) await refreshReads(work, job)
    const runtime = await startRuntime(work, options)
    let closing: Promise<void> | undefined
    return {
      ...runtime,
      get extensions() {
        return runtime.extensions
      },
      get extensionView() {
        return runtime.extensionView
      },
      close: () => (closing ??= runtime.close().finally(() => instances.delete(work.db))),
    }
  } catch (error) {
    instances.delete(work.db)
    throw error
  }
}
async function startRuntime(work: Work, options: Options) {
  let closed = false
  const shutdown = new AbortController()
  const active = new Map<string, Promise<void>>()
  const local = new Map<string, AbortController>()
  const live = new Map<string, Live>()
  const base = capabilities(work)
  const windows = windowCapabilities(work)
  const extra = extensions(work, await plugins(options.plugins ?? []))
  function show(event: Live) {
    live.set(event.taskId, event)
    work.db.publish(event)
  }
  const pi = await piRuntime(
    work,
    {
      ...base,
      ...options,
      focusedConnector: extra.focusedConnector,
      enabled: (name, job) => extra.enabled(name, job) && (options.enabled?.(name, job) ?? true),
      tools: [...(base.tools ?? []), ...extra.tools, ...windows.tools, ...(options.tools ?? [])],
      instructions: (job) =>
        [
          base.instructions?.(job),
          extra.instructions(job),
          researchInstructions(work, job),
          options.instructions?.(job),
        ]
          .filter(Boolean)
          .join('\n\n'),
      permission: async (call, job) =>
        (await windows.permission(call, job)) ??
        (await base.permission?.(call, job)) ??
        (await extra.permission(call, job)) ??
        options.permission?.(call, job),
    },
    show,
  )

  async function execute(job: Job): Promise<Completion | undefined> {
    try {
      if (closed) return
      const turn = work.db.require('turns', job.turnId)
      if (
        turn.requests.some(
          (q) => (q.selection || q.methodSelection || q.originalSelection) && q.answer === '取消运行',
        )
      )
        return {
          status: 'stopped',
          reply: turn.requests.some((q) => q.originalSelection)
            ? '已取消运行，未修改原件。'
            : '已取消运行，未执行程序。',
        }
      const needsInput = work.db.require('plans', job.turnId).channel?.reference
      if (turn.model === localTools || needsInput) {
        const control = new AbortController()
        local.set(job.taskId, control)
        try {
          if (turn.status === 'stopping') return { status: 'stopped', reply: '' }
          if (needsInput) await work.prepareChannelInput(job, control.signal)
          control.signal.throwIfAborted()
          if (turn.model === localTools) return await localRun(work, job, control.signal)
        } catch (error) {
          if (!control.signal.aborted) throw error
          // Closing leaves the job resumable. A deliberate stop retires this attempt.
          return closed ? undefined : { status: 'stopped', reply: '' }
        } finally {
          local.delete(job.taskId)
        }
      }
      return await pi.run(job)
    } catch (error) {
      if (closed) return
      if (!(error instanceof WorkError)) console.error('Runtime', error)
      return {
        status: 'failed',
        reply: live.get(job.taskId)?.text ?? '',
        error: error instanceof WorkError ? error.message : '执行未完成，请检查模型设置和主机日志',
      }
    }
  }
  // A completed model call and a committed SQLite transaction are different
  // boundaries. Keep this job's slot until its result is durable. Never send the
  // prompt or execute tools again in order to retry a failed terminal write.
  async function settle(job: Job) {
    const start = await startInterval(work, job).catch(() => undefined)
    if (closed || !work.current(job)) return
    const result = await execute(job)
    if (!result) return
    if (start) result.workspace = await finishInterval(work.db, start).catch(() => undefined)
    let backoff = 250
    while (!closed) {
      try {
        work.finish(job.turnId, result, job.attempt)
        return
      } catch (e) {
        if (closed) return
        if (backoff === 250) {
          console.error('Could not save the turn. Retrying the local transaction.', e)
          show({ type: 'live', ...job, text: result.reply, saving: true })
        }
        await delay(backoff, undefined, { signal: shutdown.signal }).catch(() => {})
        backoff = Math.min(backoff * 2, 15000)
      }
    }
  }
  function run(taskId: string, previous?: Job) {
    if (closed) return
    if (active.has(taskId)) {
      const control = local.get(taskId)
      if (control) {
        const id = work.db.get('tasks', taskId)?.active
        if (id && work.db.get('turns', id)?.status === 'stopping') control.abort()
        return
      }
      pi.wake(taskId)
      return
    }
    const current = work.db.get('tasks', taskId)?.active
    if (!current) return
    const turn = work.db.require('turns', current)
    if (
      turn.status === 'waiting' &&
      turn.requests.some((q) => (q.selection || q.methodSelection || q.originalSelection) && !q.answer)
    )
      return
    if (previous?.turnId === current && previous.attempt === turn.attempt) return
    const job = { turnId: current, taskId, attempt: turn.attempt }
    // Register before any execution that might synchronously publish another change.
    const done = Promise.resolve()
      .then(() => settle(job))
      .finally(() => {
        live.delete(taskId)
        active.delete(taskId)
        if (!closed) run(taskId, job)
      })
      .catch((error) => {
        if (!closed) console.error('Could not continue the queue', error)
      })
    active.set(taskId, done)
  }
  function changed(taskId: string) {
    if (closed) return
    const task = work.db.get('tasks', taskId)
    if (!task) return
    if (task.parent?.mode === 'delegate') projectReader(work.db, task)
    run(taskId)
    if (!task.active) return
    const parent = work.db.get('turns', task.active)
    for (const row of parent?.delegations ?? []) {
      const child = work.db.get('tasks', row.taskId)
      if (!child) continue
      if (!child.active) projectReader(work.db, child)
      else run(row.taskId)
    }
  }
  const off = work.db.subscribe((p) => {
    if (p.type === 'changed' && p.taskId) changed(p.taskId)
  })
  for (const job of work.active()) changed(job.taskId)
  return {
    live,
    get extensions() {
      return extra.view.entries
    },
    get extensionView() {
      return extra.view
    },
    manageExtensions: extra.change,
    programSource: extra.programSource,
    async close() {
      if (closed) return
      closed = true
      shutdown.abort()
      work.windows.close()
      off()
      for (const control of local.values()) control.abort()
      await pi.close()
      await extra.close()
      await Promise.allSettled(active.values())
    },
  }
}
