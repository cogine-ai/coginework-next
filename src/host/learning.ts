import type { Lesson, LessonEvidence, Experiment, SuggestedEdit } from '../protocol/learning.ts'
import type { Task, Turn, Method } from '../protocol/views.ts'
import type { ActionOf } from '../protocol/commands.ts'
import { correctionText, correctionsOf } from '../protocol/revisions.ts'
import { usedMethod, savingMethod } from './method-changes.ts'
import { changeAgent } from './agents.ts'
import { check } from './errors.ts'
import { digest, stable, type Store } from './store.ts'
import type { Work } from './work.ts'
import { modelRef } from './runtime/models.ts'

const oneOff =
  /(?:仅限|只限|只对|仅对|就这|本次|这一次|这次|例外|临时|今天|明天|昨天|周[一二三四五六日天]|这份|这一份|这张|这条|不要.{0,4}(?:记住|更新方法|保存|学习)|this time|for now|today|don't learn)/iu
const privateData =
  /[0-9@/\\]|(?:\.[a-z]{2,5}\b|密码|密钥|令牌|电话|身份证|私钥|token|secret|password)/iu
const normalize = (line: string) =>
  line
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase()
function similar(a: string, b: string) {
  const grams = (text: string) => {
    const s = normalize(text)
    return new Set(Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)))
  }
  const x = grams(a),
    y = grams(b)
  let common = 0
  for (const word of x) if (y.has(word)) common++
  return common >= 4 && (2 * common) / (x.size + y.size) >= 0.48
}
function evidence(t: Turn) {
  const corrections = correctionsOf(t)
  if (corrections.some((c) => c.state !== 'applied')) return
  const value = correctionText(t) || t.text
  if (oneOff.test(value)) return
  const clauses = value
    .split(/[\n。；!?！？]/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6 && s.length <= 100 && !privateData.test(s))
  return clauses.find((s) =>
    /纠正|搞错|又错|请改|改为|改成|别再|应(?:该)?(?:先|按|当|该|以|用|在)|不是.+是|才对|别用|不要.+(?:改|要|请|用|应该|先)|顺序反了|instead of|should be|correction/iu.test(
      s,
    ),
  )
}
function scopeFor(task: Task, method: Lesson['method']) {
  return digest(stable([task.agentId, method.id, method.revision, [...task.roots].sort()]))
}
function allowed(t: Turn, task: Task) {
  return (
    !task.archived &&
    !task.legacy &&
    !task.parent &&
    task.origin === 'direct' &&
    t.status === 'done' &&
    !t.schedule &&
    !t.methodTrial &&
    !t.example &&
    !t.experiment &&
    !t.refreshOf &&
    !t.reversal &&
    !t.skill &&
    !t.originals?.length &&
    !t.actions?.length &&
    !t.requests.some((r) => r.methodChange || r.preference) &&
    t.model !== 'workbench' &&
    !!t.outcome &&
    ['replied', 'delivered'].includes(t.outcome.state)
  )
}
// A repeated human correction opens a comparison, never a permanent rule.
// Only a short, relevant clause crosses into the isolated comparison.
export function learn(db: Store, task: Task, t: Turn) {
  if (!allowed(t, task) || t.lesson || !db.get('plans', t.id)?.authorized) return
  const quote = evidence(t)
  if (!quote || savingMethod(db, t)) return
  const method = usedMethod(db, t)
  if (
    !method ||
    method.shortcut ||
    method.recipe ||
    method.instructions.length > 4000 ||
    method.agentId !== task.agentId ||
    method.legacy
  )
    return
  const live = db.get('methods', method.id)
  if (!live?.enabled || live.revision !== method.revision) return
  if (!t.method && !correctionText(t)) {
    const last = db.list(
      'turns',
      "AND parent=? AND state='done' AND id<>? ORDER BY seq DESC LIMIT 1",
      task.id,
      t.id,
    )[0]
    if (last?.method?.id !== method.id || last.method.revision !== method.revision) return
  }
  const scope = scopeFor(task, method)
  const rows = db.list('coaching', 'AND parent=? ORDER BY touched DESC, seq DESC LIMIT 20', scope)
  for (const r of rows.slice(19)) db.remove('coaching', r.id)
  const recent = rows.filter((r) => Date.now() - r.time < 30 * 86400000 && similar(r.quote, quote))
  const old = recent.find((r) => r.taskId !== task.id && db.get('tasks', r.taskId)?.archived === false)
  const signal: LessonEvidence = { quote, taskId: task.id, turnId: t.id }
  db.put('coaching', { ...signal, id: t.id, time: Date.now() }, scope)
  if (!old || recent.some((r) => db.get('turns', r.turnId)?.lesson)) return
  const prior = db.get('tasks', old.taskId)
  if (!prior || scopeFor(prior, method) !== scope) return
  t.lesson = {
    method: { id: method.id, name: method.name, revision: method.revision },
    scope,
    project:
      task.roots
        .map((id) => db.get('roots', id)?.name)
        .filter(Boolean)
        .join('、') || '未指定工作目录',
    evidence: [{ quote: old.quote, taskId: old.taskId, turnId: old.turnId }, signal],
  }
  db.turn(t)
}

export function autoCompare(work: Work, t: Turn) {
  if (!t.lesson || t.lesson.comparison || t.lesson.dismissed || !t.model.startsWith('ollama/'))
    return false
  try {
    const { provider, modelId } = modelRef(t.model)
    const url = new URL(work.catalog.models.getModel(provider, modelId)?.baseUrl ?? '')
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

export function eligible(work: Work, a: ActionOf<'method.compare' | 'method.decide'>) {
  const { db } = work
  const source = db.require('turns', a.turnId)
  const task = db.require('tasks', a.taskId)
  const lesson = source.lesson
  check(
    lesson &&
      !lesson.saved &&
      !lesson.dismissed &&
      source.taskId === task.id &&
      allowed(source, task) &&
      !task.active &&
      lesson.method.revision === a.revision,
    'outdated',
    '这次建议已经处理，或任务正在继续。',
  )
  const current = db.require('methods', lesson.method.id)
  const test = lesson.comparison ? db.require('turns', lesson.comparison.turnId) : undefined
  if (a.kind === 'method.decide' && a.choice === 'dismiss') return { source, lesson, current, test }
  check(
    current.enabled &&
      current.revision === a.revision &&
      scopeFor(task, current) === lesson.scope &&
      lesson.evidence.every((r) => {
        const from = db.get('tasks', r.taskId)
        return from && !from.archived && scopeFor(from, current) === lesson.scope
      }),
    'changed_method',
    '方法版本或项目已改变，请重新核对。',
  )
  check(
    !test || ['done', 'failed', 'stopped'].includes(test.status),
    'busy',
    '正在试用，请等这次比较结束。',
  )
  return { source, lesson, current, test }
}
export function changedInstructions(m: Method, d: SuggestedEdit) {
  const i = m.instructions.indexOf(d.before)
  check(
    d.before.trim().length > 1 &&
      d.before !== d.after &&
      d.after.trim() &&
      i !== -1 &&
      m.instructions.lastIndexOf(d.before) === i &&
      !privateData.test(d.after) &&
      !oneOff.test(d.after) &&
      !/[\r\n]/.test(d.after),
    'not_precise',
    '尚未找到可以独立复用的局部改动。',
  )
  return m.instructions.slice(0, i) + d.after + m.instructions.slice(i + d.before.length)
}
export function decide(work: Work, a: ActionOf<'method.decide'>) {
  const { source, lesson, current, test } = eligible(work, a)
  let revision = current.revision
  if (a.choice === 'dismiss') lesson.dismissed = true
  else {
    const trial = test?.experiment
    check(
      test?.id &&
        a.comparisonId === test.id &&
        test.status === 'done' &&
        trial?.draft &&
        !trial.reason &&
        trial.sourceTurn === source.id &&
        trial.previous?.trim() &&
        trial.proposed?.trim() &&
        trial.previous.trim() !== trial.proposed.trim(),
      'missing_proof',
      '请先使用另一份材料比较两版，核对结果确有改善。',
    )
    const { id, name, agentId, description, enabled, sourceTask } = current
    const saved = changeAgent(work.db, work.catalog, {
      kind: 'method.save',
      methodId: id,
      name,
      agentId,
      description,
      enabled,
      sourceTask,
      revision,
      instructions: changedInstructions(current, trial.draft),
    })
    lesson.saved = revision = saved.revision!
  }
  work.db.turn(source)
  return { taskId: source.taskId, turnId: source.id, entityId: current.id, revision }
}
export function experiment(work: Work, a: ActionOf<'method.compare'>) {
  const { source, lesson, current, test } = eligible(work, a)
  const data: Experiment = { sourceTask: source.taskId, sourceTurn: source.id }
  if (a.sample) {
    check(test?.experiment?.draft, 'missing_comparison', '先让助手提出改动。')
    data.draft = { ...test.experiment.draft, sample: a.sample }
  } else check(!test?.experiment?.draft, 'missing_sample', '请另给一份新材料。')
  return { source, lesson, current, data }
}
