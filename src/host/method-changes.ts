import { diffLines } from 'diff'
import type { Method, Request, Turn } from '../protocol/views.ts'
import { correctionText } from '../protocol/revisions.ts'
import type { Store } from './store.ts'
import { check } from './errors.ts'

type Change = NonNullable<Request['methodChange']>
type Draft = Change['draft']
const words = (t: Turn) => correctionText(t) || t.text
const fresh =
  /(?:另存|另外(?:保存|建立)|新建|(?<!更)新方法|独立方法|副本|另一个|单独存|as (?:a )?(?:new|copy)|separate (?:method|copy))/iu
const updating =
  /(?:更改|更新|修正|纠正|修改|改进|优化|改掉|调整|补充|替换|改写|写入|写回|加入|加到|记入|放进|加进|变更).{0,28}(?:方法|流程)|(?:方法|流程).{0,28}(?:修订|改成|改为|改一下|改掉|更新|修改|纠正|升级|加上|补充)|(?:以后|今后|下次).{0,12}(?:都|也|要|一律|按|这样)|(?:update|revise|change|fix|amend).{0,24}(?:method|workflow)|from now on/iu
const negated =
  /(?:不要|不用|别|无需|不必|禁止|暂不|无需再).{0,6}(?:修改|更新|记住|保存|改动|改写|覆盖)|(?:仅限|只限|只对|仅对|就|只改)这次|this time only|do not (?:change|save|update)/iu

// Only the method actually used in this task can become an edit target.
// Never infer identity from the model's spelling or from the account library.
export function usedMethod(db: Store, t: Turn) {
  if (t.method) return db.get('plans', t.id)?.method
  const rows = db.list(
    'turns',
    "AND parent=? AND state='done' AND json_extract(body,'$.legacy') IS NULL AND (json_extract(body,'$.method.id') IS NOT NULL OR EXISTS (SELECT 1 FROM json_each(body,'$.requests') WHERE json_extract(value,'$.methodChange.saved.id') IS NOT NULL AND json_extract(value,'$.methodChange.base.id') IS NOT NULL AND json_extract(value,'$.answer')='允许一次')) ORDER BY seq DESC LIMIT 1",
    t.taskId,
  )
  const last = rows[0]
  if (!last) return
  const saved = last.requests.findLast(
    (q) => q.methodChange?.base && q.methodChange.saved && q.answer === '允许一次',
  )?.methodChange?.saved
  if (saved) {
    const version = db.get('versions', saved.id + '_' + saved.revision)
    if (version && 'instructions' in version) return { ...version, id: saved.id } as Method
  }
  return db.get('plans', last.id)?.method
}

function newCopy(text: string) {
  return fresh.test(
    text.replace(
      /(?:不用|不要|无需|不必|别|不).{0,5}(?:另存(?:为)?(?:一份|一个)?(?:副本|独立方法|新的?方法)?|新建(?:方法)?|副本)/gu,
      '',
    ),
  )
}

export const trialTools = new Set([
  'ask_user',
  'calculate',
  'compare_lists',
  'read_material',
  'write_document',
  'edit_document',
  'analyze_table',
  'select_rows',
  'summarize_table',
  'record_decisions',
  'check_delivery',
  'try_page',
  'create_poster',
  'fill_pdf',
  'more_tools',
])
function target(db: Store, t: Turn) {
  const message = words(t)
  if (newCopy(message) || !updating.test(message)) return
  const used = usedMethod(db, t)
  if (!used) return
  const method = db.get('methods', used.id)
  if (method?.agentId !== db.require('tasks', t.taskId).agentId) return
  return { ...used, id: method.id }
}

export function savingMethod(db: Store, t: Turn) {
  const text = words(t)
  if (
    t.example ||
    t.methodTrial ||
    (negated.test(text) && !newCopy(text)) ||
    /^(?:请问|想知道|告诉我)?(?:怎么|如何|怎样|能否解释|解释|how (?:can|do) I)\s*(?:保存|更新|修改|save|update|change)/iu.test(
      text.trim(),
    )
  )
    return false
  return (
    /存为方法|沉淀|保存.{0,16}方法|方法库|复用|保存.{0,12}流程|另存.{0,12}方法|save.{0,18}(workflow|method)|reuse/i.test(
      text,
    ) || !!target(db, t)
  )
}

export function methodHint(db: Store, t: Turn) {
  if (!db.get('plans', t.id)?.authorized || !savingMethod(db, t)) return ''
  const base = target(db, t)
  if (!base) return ''
  return (
    '用户希望更新这个任务实际使用的方法。用 save_method 提交基于原文最小修改的完整新版，保留无关约定，去掉本次数据。用户可以先试用或另存，确认前不要说已更新。\n' +
    JSON.stringify({
      name: base.name,
      revision: base.revision,
      description: base.description,
      instructions: base.instructions,
    }) +
    '\n'
  )
}

// Tie acknowledgements to the user's decision and the saved revision.
// A proposed method, a separate copy and an update are different outcomes.
export function methodRequest(t: Turn) {
  return t.requests.findLast((q) => q.methodChange && q.revision === t.revision)
}

export function methodGap(db: Store, t: Turn) {
  if (t.methodTrial || t.example) return
  const q = methodRequest(t)
  const saved = q?.methodChange?.saved
  if (saved || q?.answer === '拒绝') return
  const step = t.steps.slice(t.revisedAfterStep ?? 0).findLast((s) => s.name === 'save_method')
  if (
    !q &&
    !step &&
    (!updating.test(words(t)) ||
      !/(?:方法|流程|method|workflow)/iu.test(words(t)) ||
      !savingMethod(db, t))
  )
    return
  const base = q?.methodChange?.base
  if (base) {
    const now = db.get('methods', base.id)
    if (!now?.enabled || now.revision !== base.revision)
      return '方法已改版或停用，本次未覆盖。请先核对当前版本。'
  }
  if (step?.status === 'error') return '本次没有保存方法。' + (step.summary || '请核对当前版本。')
  if (!q && step?.status === 'done') return
  return '本次还没有保存方法，需先核对拟修改的内容。'
}

export function methodNotice(db: Store, t: Turn, text: string) {
  const q = methodRequest(t)
  const c = q?.methodChange
  if (c?.base && c.saved && q?.answer === '另存为独立方法')
    return (
      '已另存为「' +
      c.saved.name +
      '」第 ' +
      c.saved.revision +
      ' 版。「' +
      c.base.name +
      '」保持不变。'
    )
  if (c?.saved) return
  if (q?.answer === '拒绝') return '已取消，本次没有保存方法。'
  if (
    !/(?:已经?|成功|帮你|为你|我会|我已).{0,30}(?:更新|新建|写回|记住|保存|修改|修订|升级|生效|改好|调整)|(?:方法|流程).{0,9}(?:已|成功)|\b(?:updated|saved|changed|remembered)\b/iu.test(
      text,
    ) &&
    !q
  )
    return
  return methodGap(db, t)
}

// Diff each field in its own right. A line moving between the short
// description and the actual instructions changes what the agent does.
function methodDiff(before: Draft, after: Draft) {
  const lines: string[] = []
  for (const [key, label] of [
    ['name', '名称'],
    ['description', '用途'],
    ['instructions', '执行说明'],
  ] as const) {
    const old = before[key]
    const current = after[key]
    if (old === current) continue
    lines.push(label)
    const parts = diffLines(old + '\n', current + '\n', { timeout: 50, maxEditLength: 3000 }) ?? [
      { value: old + '\n', removed: true, added: false },
      { value: current + '\n', added: true, removed: false },
    ]
    for (const part of parts) {
      const marker = part.added ? '+ ' : part.removed ? '− ' : '  '
      for (const line of part.value.split('\n').slice(0, -1)) lines.push(marker + line)
    }
  }
  return lines.join('\n')
}
export function methodProposal(db: Store, t: Turn, draft: Draft, assistant: string) {
  if (!savingMethod(db, t)) return { block: '用户没有要求保存或本次仅为例外。' }
  if (methodRequest(t)?.methodChange?.saved) return { block: '本轮已经保存方法，无需重复提交。' }
  if (t.requests.some((q) => q.methodChange && q.revision === t.revision && q.answer === '拒绝'))
    return { block: '本轮已拒绝保存方法，请勿重复确认。' }
  const prior = target(db, t)
  if (updating.test(words(t)) && !prior && !newCopy(words(t)))
    return { block: '没有找到本任务实际采用的方法。请先选择方法或明确另存。' }
  if (!prior)
    return {
      kind: 'permission' as const,
      title: '为「' + assistant + '」保存方法「' + draft.name + '」？',
      translations: {
        en: {
          title: 'Save method “' + draft.name + '” for “' + assistant + '”?',
          detail:
            draft.description +
            '\n' +
            draft.instructions +
            '\nTakes effect the next time you use this method.',
        },
      },
      detail: draft.description + '\n' + draft.instructions + '\n下次选择该方法时生效。',
      options: ['允许一次', '拒绝'],
      methodChange: { draft },
    }
  const live = db.get('methods', prior.id)
  if (!live?.enabled || live.revision !== prior.revision)
    return { block: '正在使用的方法已停用或已被别人改版，未覆盖。请先选用新版，再重新核对差异。' }
  const diff = methodDiff(prior, draft)
  if (!diff) return { block: '与正在使用的方法完全一致，无需保存新版本。' }
  const base = { id: prior.id, revision: prior.revision, name: prior.name }
  const schedules = db
    .list('schedules', "AND parent=? AND state='on'", prior.agentId)
    .filter((s) => s.methodId === prior.id && s.methodRevision !== undefined)
  return {
    kind: 'permission' as const,
    title: '将「' + prior.name + '」更新到第 ' + (prior.revision + 1) + ' 版？',
    translations: {
      en: {
        title: 'Update “' + prior.name + '” to v' + (prior.revision + 1) + '?',
        detail:
          'Existing tasks for “' +
          assistant +
          '” will keep using v' +
          prior.revision +
          '.\n' +
          diff
            .split('\n')
            .map((line) =>
              line === '名称'
                ? 'Name'
                : line === '用途'
                  ? 'Purpose'
                  : line === '执行说明'
                    ? 'Instructions'
                    : line,
            )
            .join('\n') +
          (prior.recipe ? '\nCalculation rules stay the same.' : '') +
          (schedules.length
            ? '\nSchedules pinned to the old version will pause: ' + schedules.length + '.'
            : ''),
      },
    },
    detail:
      '「' +
      assistant +
      '」已开始的任务仍使用第 ' +
      prior.revision +
      ' 版。\n' +
      diff +
      (prior.recipe ? '\n原有统计口径保持不变。' : '') +
      (schedules.length ? '\n更新会暂停 ' + schedules.length + ' 个固定使用旧版的计划。' : ''),
    options: ['允许一次', '另存为独立方法', '拒绝'],
    methodChange: { base, draft },
  }
}

export function approvedMethod(db: Store, t: Turn, id: string, draft: Draft) {
  const q = t.requests.find((q) => q.id === id && q.revision === t.revision)
  const change = q?.methodChange
  check(
    q &&
      change &&
      (q.answer === '允许一次' || q.answer === '另存为独立方法') &&
      change.draft.name === draft.name &&
      change.draft.description === draft.description &&
      change.draft.instructions === draft.instructions,
    'not_approved',
    '请先确认本次方法和改动。',
  )
  const base = change.base
  const copy = !!base && q.answer === '另存为独立方法'
  const original = base ? db.require('methods', base.id) : undefined
  const agentId = db.require('tasks', t.taskId).agentId
  check(!base || original?.agentId === agentId, 'method_owner', '方法不属于本任务的助手。')
  const prior = copy ? undefined : original
  return {
    kind: 'method.save' as const,
    agentId,
    enabled: true,
    ...draft,
    name: copy && draft.name === base?.name ? draft.name + '（副本）' : draft.name,
    sourceTask: prior?.recipe ? prior.sourceTask : t.taskId,
    shortcut: prior?.shortcut,
    revision: copy ? 0 : (base?.revision ?? 0),
    methodId: copy ? undefined : base?.id,
  }
}
