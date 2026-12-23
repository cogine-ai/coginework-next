import { resolveGuide, needKey, toGuide, type Binding, type Need } from '../protocol/method-guide.ts'
import type { Method, Turn } from '../protocol/views.ts'
import type { ActionOf } from '../protocol/commands.ts'
import { verifiedFiles } from '../protocol/delivery.ts'
import { check } from './errors.ts'
import { key, stable, type Store } from './store.ts'
import { changeAgent } from './agents.ts'
import { parseTable } from './files/tables.ts'
import { difference } from './files/select.ts'
import { stash, readResource } from './files/resources.ts'
import type { Work } from './work.ts'

function resolve(work: Work, needs: Need[], choices: Binding[]) {
  check(
    new Set(choices.map(needKey)).size === choices.length &&
      choices.every((c) => needs.some((n) => needKey(c) === needKey(n))),
    'unknown_dependency',
    '请只映射清单中的依赖。',
  )
  const items = resolveGuide(needs, choices, work.extensions)
  const blockers = items.filter((x) => x.reason && !x.need.optional)
  check(
    !blockers.length,
    'missing_dependency',
    '请在方法库核对依赖。' +
      blockers.map((x) => x.need.purpose + ' · ' + needKey(x.need) + ' · ' + x.reason).join('，'),
  )
  return items
}

export function importMethod(work: Work, a: ActionOf<'method.import' | 'method.bind'>) {
  const { db, catalog } = work
  if (a.kind === 'method.import') {
    const { name, description, instructions, recipe, shortcut, requires, example, revision } = a.guide
    const resolved = resolve(work, requires, a.bindings)
    const exampleId = key()
    db.put('examples', { id: exampleId, sample: example }, a.agentId)
    return changeAgent(
      db,
      catalog,
      {
        kind: 'method.save',
        name,
        description,
        instructions,
        shortcut,
        agentId: a.agentId,
        revision: 0,
        enabled: true,
      },
      {
        recipe,
        guide: {
          requires,
          from: revision,
          exampleId,
          bindings: resolved.filter((x) => !x.reason).map((x) => x.selection),
        },
      },
    )
  }
  const current = db.require('methods', a.methodId)
  check(current.guide && current.revision === a.revision, 'changed_method', '请重新检查方法版本。')
  const { name, description, instructions, shortcut, agentId, enabled, sourceTask } = current
  const bindings = resolve(work, current.guide.requires, a.bindings)
    .filter((x) => !x.reason)
    .map((x) => x.selection)
  check(stable(current.guide.bindings) !== stable(bindings), 'unchanged', '依赖没有变动。')
  return changeAgent(
    db,
    catalog,
    {
      kind: 'method.save',
      methodId: a.methodId,
      revision: a.revision,
      name,
      description,
      instructions,
      shortcut,
      agentId,
      enabled,
      sourceTask,
    },
    { guide: { ...current.guide, bindings } },
  )
}

export function sharedMethod(db: Store, id: string, revision: number) {
  const m = db.require('methods', id)
  check(m.guide && m.revision === revision, 'changed_method', '方法已更新或没有公开样例，请重新选择。')
  return toGuide(m, db.require('examples', m.guide.exampleId).sample, m.guide.requires)
}
export function exampleRun(work: Work, a: ActionOf<'method.example'>) {
  const { db } = work
  const { methodId, revision } = a
  const method = db.require('methods', methodId)
  const { example } = sharedMethod(db, methodId, revision)
  const files: string[] = []
  if (example.material) {
    const { name, text } = example.material
    const file = stash(db, name, Buffer.from(text))
    db.put('resources', file)
    files.push(file.id)
  }
  return {
    input: {
      kind: 'task.start' as const,
      methodId,
      methodRevision: revision,
      agentId: method.agentId,
      files,
      model: method.recipe || method.shortcut ? 'workbench' : a.model,
      title: ('样例 · ' + method.name).slice(0, 128),
      text: method.recipe ? '' : example.prompt,
    },
    example: { id: method.guide!.exampleId, checks: example.checks },
  }
}
export function checkExample(db: Store, t: Turn) {
  if (!t.example) return
  const { verify } = db.require('examples', t.example.id).sample
  const results: NonNullable<typeof t.example.results> = []
  if (verify?.file)
    results.push({
      text: '成果格式 .' + verify.file,
      passed: verifiedFiles(t).some((f) =>
        f.name.toLowerCase().endsWith('.' + verify.file!.toLowerCase()),
      ),
    })
  if (verify?.table) {
    let issue: string | undefined = '需要一份可读回的表格'
    const files = verifiedFiles(t).filter((f) => /\.(?:csv|tsv|xlsx)$/i.test(f.name))
    if (files.length === 1)
      try {
        const file = files[0]!
        const content = readResource(db, db.require('resources', file.resourceId))
        const rows = parseTable(file.name, content, undefined, true)
        const split = /\.xlsx$/i.test(file.name) ? rows.findIndex((r) => !r.length) : -1
        issue = difference(verify.table, split < 0 ? rows : rows.slice(0, split))
      } catch {
        /* Treat an unreadable result as missing evidence. */
      }
    results.push({
      text: issue ? '样例表格 · ' + issue : '读回并核对表头和 ' + (verify.table.length - 1) + ' 行数据',
      passed: !issue,
    })
  }
  for (const value of verify?.replyIncludes ?? [])
    results.push({ text: '答复包含「' + value + '」', passed: t.reply.includes(value) })
  for (const value of verify?.replyExcludes ?? [])
    results.push({
      text: '答复不包含「' + value + '」',
      passed: !!t.reply.trim() && !t.reply.includes(value),
    })
  t.example.results = results
}

// A binding refers to this installation only. Re-check versions again
// at execution after a queue, restart, or resolution of an ambiguous name.
export function prepareGuide(work: Work, method: Method | undefined, t: Turn) {
  const guide = method?.guide
  if (!guide || t.model === 'workbench') return
  const known = resolve(work, guide.requires, guide.bindings)
  const plan = work.db.require('plans', t.id)
  const linked = known.filter(
    (x) => !x.reason && guide.bindings.some((b) => needKey(b) === needKey(x.need)),
  )
  const primary = linked.find((r) => r.need.source === 'skill' && !r.need.optional)
  if (primary && plan.authorized) {
    const skill = work.skills.get(primary.selection.local)
    check(
      skill && skill.version === primary.selection.version,
      'changed_skill',
      '请重新核对已绑定的技能。',
    )
    t.skill = { id: primary.selection.local, name: skill.name, version: skill.version }
  }
  return linked
}
export function guideHints(work: Work, t: Turn, method: Method) {
  const items = prepareGuide(work, method, t)
  if (!items?.length) return ''
  return (
    '方法在本机使用以下已映射的依赖。执行前仍须检查实际能力与本次用户授权。样例只使用所附材料。\n' +
    JSON.stringify(
      items.map(({ need, selection }) => ({
        purpose: need.purpose,
        source: need.source,
        id: selection.local,
        tools: need.tools,
        version: selection.version,
      })),
    )
  )
}
