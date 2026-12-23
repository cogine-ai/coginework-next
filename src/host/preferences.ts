import type { ActionOf } from '../protocol/commands.ts'
import type { Agent, Preference, Task, Turn } from '../protocol/views.ts'
import { limitedPreference, localDay } from '../protocol/memory.ts'
import { readResource } from './files/resources.ts'
import { check } from './errors.ts'
import { type Store, key } from './store.ts'
import { z } from '../protocol/schema.ts'

// Reading a preference and changing one are separate operations. A model
// saying it remembered something cannot stand in for the host's write.
const optOut =
  /(?:不要|不用|无需|不必|别|禁止)\s*(?:再|替我|帮我)?(?:记住|记下|(?:保存|记录).{0,8}(?:记忆|偏好))|\b(?:do not|don't|never) (?:save|remember)\b/iu
const explicit =
  /(?:^|请|需要你|希望你|帮我|以后|今后|务必|[，。！\n])\s*(?:你|帮我|请|替我|要|也|先|还要|长期|务必){0,3}\s*(?:记住|牢记)|(?:保存|更新|替换|记入|记下).{0,15}偏好|(?:偏好|习惯).{0,16}(?:写入记忆|请保存|记下来)|\b(?:please remember|remember (?:that|my|to)|save (?:this|my) preference)\b/iu

export function asksToRemember(t: Turn) {
  const text = t.correction?.text || t.text
  return !t.refreshOf && !optOut.test(text) && explicit.test(text)
}

export function offerPreference(t: Turn) {
  const text = t.correction?.text || t.text
  return (
    !t.refreshOf &&
    !optOut.test(text) &&
    (explicit.test(text) ||
      /记住|偏好|改成习惯|以[后往]|今后|每次都|总是|记下来|牢记|长期|remember|preference|always|from now on/iu.test(
        text,
      ))
  )
}

export function declinedPreference(t: Turn) {
  return t.requests.some((q) => q.preference && q.answer === '拒绝' && q.revision === t.revision)
}

export function unsavedPreference(t: Turn) {
  return (
    asksToRemember(t) &&
    !t.steps
      .slice(t.revisedAfterStep ?? 0)
      .some((s) => s.name === 'remember_preference' && s.status === 'done')
  )
}

export function preferenceClaim(text: string) {
  return /(?:已经?|成功|我会|我将|本人已)(?:为你|为您|帮你|帮您|将.{0,28}|把.{0,28})?(?:记住|记下|牢记|保存|记录|存入|更新了偏好)|(?:已|成功)写入.{0,10}记忆|(?:记住|记下|保存)了|\b(?:i(?:'ve| have)? (?:saved|remembered)|i(?:'ll| will) remember|preference (?:was |has been )?saved)\b/iu.test(
    text,
  )
}

type Edit = NonNullable<ActionOf<'agent.save'>['conditions']>[number]
export function editConditions(db: Store, agent?: Agent, edits?: Edit[]) {
  if (!edits) return agent?.conditions
  const used = new Set<string>()
  const rows: Preference[] = edits.map((edit) => {
    const old = agent?.conditions?.find((p) => p.id === edit.id)
    check(!edit.id || (old && !used.has(old.id)), 'changed_preference', '请重新核对偏好版本')
    if (old) used.add(old.id)
    const { scope, target, expires, preference } = edit
    if (scope === 'assistant')
      check(!target && expires, 'require_date', '请为助手的临时偏好选择截止日，长期习惯可写在上方。')
    if (scope === 'project')
      check(target && db.get('roots', target), 'wrong_root', '请选择一个工作目录')
    if (scope === 'task')
      check(
        target && agent && db.get('tasks', target)?.agentId === agent.id,
        'wrong_task',
        '请选择这个助手的任务',
      )
    if (
      old &&
      preference === old.preference &&
      expires === old.expires &&
      target === old.target &&
      old.scope === scope
    )
      return old
    return {
      ...edit,
      id: old?.id ?? key(),
      created: Date.now(),
      revision: (agent?.revision ?? 0) + 1,
      source: old?.source,
    }
  })
  check(
    rows.length <= 48 && rows.reduce((n, p) => n + p.preference.length, 0) <= 8000,
    'memory_full',
    '临时和项目偏好已满，请先在助手设置中整理。',
  )
  check(
    new Set(rows.map((p) => JSON.stringify([p.scope, p.target, p.preference]))).size === rows.length,
    'duplicate_preference',
    '同一范围有重复偏好。',
  )
  return rows.length ? rows : undefined
}
type Offer = { scope?: string; preference: string; expires?: string; rootId?: string; turnId?: string }

// The tool shows project names. Resolve a unique displayed name here and
// persist only its stable id. An ordinal or an ambiguous name is not an id.
export function projectReference(db: Store, task: Task, ref?: string) {
  if (!ref || task.roots.includes(ref)) return ref
  const found = task.roots.filter((id) => db.require('roots', id).name === ref)
  return found.length === 1 ? found[0] : ref
}

// Project documents change independently of preferences. Do not let an
// identifier copied solely from a project guide freeze an example as a rule.
// Explicit values from the person's message are always eligible.
function checkExamples(db: Store, draft: Offer, requested: string) {
  if (!draft.turnId) return
  const guides = db.require('turns', draft.turnId).guides
  if (!guides?.length) return
  const literals = [
    ...draft.preference.matchAll(
      /[「“"\x60]([^」”"\x60\r\n]{2,120})[」”"\x60]|[a-zA-Z\d_]+(?:[-_.:/][a-zA-Z\d_]+)*/gu,
    ),
  ]
    .map((m) => m[1] ?? m[0])
    .filter((value) => value.length >= 2 && !requested.includes(value))
  if (!literals.length) return
  for (const { resource } of guides) {
    const text = readResource(db, resource).toString('utf8')
    check(
      !literals.some((value) => text.includes(value)),
      'preference_contains_example',
      '偏好混入了项目文件中的具体取值。请保留用户原话里的通用做法，去掉代入的示例后再提交。',
    )
  }
}
export function preferenceScope(db: Store, task: Task, draft: Offer, requested: string, at: number) {
  checkExamples(db, draft, requested)
  const text = requested + '\n' + draft.preference
  const date = text.match(
    /(?:截至|截止(?:到)?|有效期至|until|expires?)\s*(?:(\d{4})[年/-])?\s*(\d{1,2})[月/-]\s*(\d{1,2})/iu,
  )
  const day = localDay(new Date(at))
  const extracted = date
    ? [date[1] ?? day.slice(0, 4), date[2]!.padStart(2, '0'), date[3]!.padStart(2, '0')].join('-')
    : undefined
  const today = /仅限今天|今天有效|仅今天|只限今天|今天限定|只在今天|today only/iu.test(text)
  const expires = draft.expires ?? extracted ?? (today ? day : undefined)
  check(!today || day === expires, 'date_ambiguous', '这条偏好只在今天有效，请核对主机日期。')
  check(
    expires || !/截至|截止|有效期至|到期|\b(?:until|expires?)\b/iu.test(text),
    'need_date',
    '请明确偏好的截止日，使用 YYYY-MM-DD。',
  )
  check(
    (!expires || z.iso.date().safeParse(expires).success) && (!extracted || extracted === expires),
    'date_ambiguous',
    '请确认偏好的截止日，使用 YYYY-MM-DD。',
  )
  const roots = task.roots.map((id) => db.require('roots', id))
  const named = roots.filter((r) => text.includes(r.name))
  const boundedName = /(?:仅限|只限|只在|仅在|仅对|只对)/iu.test(text) && named.length > 0
  const taskOnly =
    /(?:仅|只|限|当前|这个|本次|本条).{0,5}(?:任务|对话|会话)|this (?:task|conversation)/iu.test(text)
  const projectOnly =
    boundedName ||
    /(?:仅|只|限|这个|当前|本|该).{0,10}(?:目录|项目|工作区)|this (?:project|folder)/iu.test(text)
  const qualifier = text
    .match(/(?:仅限|只限|只在|仅在|仅对|只对)\s*([^，。；\n]{1,30}?)(?:项目|目录|工作区)/u)?.[1]
    ?.trim()
  if (qualifier && !/^(?:当前|这个|本|该|此|本次|这个工作|当前工作|本工作|该工作)$/u.test(qualifier)) {
    const name = qualifier.replace(/^[「“"']|[」”"']$/gu, '')
    check(
      roots.some((r) => r.name === name),
      'scope_ambiguous',
      '限定的目录与当前项目不匹配，请核对工作目录。',
    )
  }
  if (!taskOnly && !today && /(?:仅限|只限)/iu.test(text) && !projectOnly && !expires)
    check(false, 'scope_ambiguous', '限定范围与当前项目不匹配。请核对任务或指定目录。')
  const scope = taskOnly
    ? 'task'
    : draft.rootId || projectOnly
      ? 'project'
      : (draft.scope ?? 'assistant')
  if (scope === 'project') {
    const rootId = projectReference(db, task, draft.rootId)
    const root = rootId
      ? roots.find((r) => r.id === rootId)
      : named.length === 1
        ? named[0]
        : roots.length === 1
          ? roots[0]
          : undefined
    check(
      root && !(named.length === 1 && named[0]!.id !== root.id),
      'root_ambiguous',
      roots.length === 1
        ? '只有一个目录时请省略 rootId。'
        : '请选择唯一目录名或 rootId。同名时请用工作目录 ID。',
    )
    return {
      scope: 'project' as const,
      target: root.id,
      expires,
      label: '仅在项目「' + root.name + '」',
    }
  }
  if (scope === 'task') return { scope: 'task' as const, target: task.id, expires, label: '仅当前任务' }
  check(
    expires || !limitedPreference(text),
    'scope_ambiguous',
    '这条偏好有适用条件，请明确项目、任务或截止日。',
  )
  return { scope: 'assistant' as const, expires, label: '这位助手的所有任务' }
}
export function saveCondition(
  db: Store,
  agent: Agent,
  task: Task,
  action: ActionOf<'agent.preference'>,
  requested: string,
  at: number,
) {
  const { scope, target, expires } = preferenceScope(db, task, action, requested, at)
  if (scope === 'assistant' && !expires) return
  const rows = [...(agent.conditions ?? [])]
  const previous = rows.filter(
    (p) =>
      p.scope === scope &&
      p.target === target &&
      p.preference === (action.replaces ?? action.preference),
  )
  check(
    !action.replaces || previous.length === 1,
    'changed_preference',
    '请在同一范围内指定要替换的整条偏好。',
  )
  const found = previous[0]
  if (found?.preference === action.preference && found.expires === expires) return agent
  const item: Preference = {
    id: found?.id ?? key(),
    scope,
    target,
    expires,
    preference: action.preference,
    revision: agent.revision + 1,
    created: Date.now(),
    source: { taskId: task.id, turnId: action.turnId },
  }
  if (found) rows.splice(rows.indexOf(found), 1, item)
  else rows.push(item)
  check(
    rows.length <= 48 && rows.reduce((n, p) => n + p.preference.length, 0) <= 8000,
    'memory_full',
    '请先在助手设置中整理项目偏好。',
  )
  check(
    !rows.some(
      (p) => p !== item && p.scope === scope && p.target === target && p.preference === item.preference,
    ),
    'duplicate_preference',
    '此范围内已有相同的偏好。',
  )
  return db.put('agents', { ...agent, conditions: rows, revision: agent.revision + 1 })
}
export function applicable(agent: Agent, task: Task, now: number) {
  const date = localDay(new Date(now))
  return (agent.conditions ?? []).filter(
    (p) =>
      (!p.expires || p.expires >= date) &&
      (p.scope === 'assistant' ||
        (p.scope === 'task' && p.target === task.id) ||
        (p.scope === 'project' && task.roots.length === 1 && p.target === task.roots[0])),
  )
}
