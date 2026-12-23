import { digest, key, type Plan, type Store } from './store.ts'
import type { Method, Request, Turn } from '../protocol/views.ts'
import { methodInstructions, selectedMethod } from './agents.ts'
import { check } from './errors.ts'

const fold = (v: string) => v.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
function available(db: Store, agentId: string) {
  return db
    .list('methods', "AND parent=? AND state='on' ORDER BY touched DESC", agentId)
    .filter((m) => m.enabled && m.agentId === agentId)
}

// A literal invocation is an explicit user selection. Quoted prose, translations,
// a description match or a model suggestion can only open the directory.
export function invocation(db: Store, agentId: string, text: string) {
  const match = fold(text).match(
    /^(?:(?:麻烦|请|能否|帮我|给我|这次|现在|先|直接|please)\s*)*(?:使用|执行|调用|套用|复用|沿用|试用|按照?|用|(?:use|run|apply|try)\s+)\s*(?:(?:我|之前|上次|已|的|保存|存下|存|这个|方法库里|方法|名为|叫|my |saved |method )\s*)*(?:[「『“《"'`])?(.+)$/iu,
  )
  if (!match) return []
  const target = match[1]!
  const found = available(db, agentId).filter((m) => {
    const name = fold(m.name)
    if (!name || !target.startsWith(name)) return false
    const rest = target.slice(name.length)
    return (
      /^(?:$|[」』”》"'`,，。.:：、!?！？；;\s]|来|帮|处理|完成|整理|方法|做|把|生成|给|分析)/u.test(
        rest,
      ) &&
      !/^[」』”》"'`\s]*(?:这个)?(?:名字|名称|这个词|三个字|四个字|造句|是什么意思|什么意思|怎么用|吗[?？]?)/u.test(
        rest,
      )
    )
  })
  const longest = Math.max(...found.map((m) => fold(m.name).length))
  return found.filter((m) => fold(m.name).length === longest)
}

export function offerMethod(plan: Plan, rows: Method[]) {
  plan.namedMethod = rows.length > 0
  plan.methodCandidates =
    rows.length > 1
      ? rows.slice(0, 12).map((m, i) => ({
          id: m.id,
          revision: m.revision,
          label:
            i +
            1 +
            ' · ' +
            m.name +
            ' v' +
            m.revision +
            ' · ' +
            (m.description || m.instructions).replaceAll(/\s+/g, ' ').slice(0, 64),
        }))
      : undefined
}
export function methodQuestion(db: Store, t: Turn): Request | undefined {
  const options = db.require('plans', t.id).methodCandidates
  if (!options?.length || t.method) return
  const labels = options.map((o) => o.label)
  return {
    id: key(),
    kind: 'question',
    methodSelection: true,
    revision: t.revision,
    title: '有同名方法，这次使用哪一个？',
    detail: labels.join('\n'),
    options: [...labels, '取消运行'],
  }
}
export function chooseMethod(db: Store, t: Turn, agentId: string, response: string) {
  if (response === '取消运行') return
  const plan = db.require('plans', t.id)
  const choices = plan.methodCandidates ?? []
  const choice = choices.find((c, i) => c.label === response || String(i + 1) === response.trim())
  check(choice, 'invalid_method', '请选择一个列出的方法或取消运行。')
  const method = selectedMethod(db, agentId, choice.id, choice.revision)!
  plan.method = method
  plan.instructions += '\n\n' + methodInstructions(method)
  t.method = { id: method.id, name: method.name, revision: method.revision }
  db.put('plans', plan, t.taskId)
}

const refFor = (m: Method) => digest(m.id + '@' + m.revision).slice(0, 12)
export function browseMethods(
  db: Store,
  turn: Turn,
  { ref, query = '', offset = 0 }: { ref?: string; query?: string; offset?: number },
) {
  const plan = db.require('plans', turn.id)
  check(plan.authorized && !plan.reader, 'method_scope', '只允许在当前助手下查找已启用的方法。')
  const all = available(db, db.require('tasks', turn.taskId).agentId)
  if (ref) {
    const hits = all.filter((m) => refFor(m) === ref)
    check(hits.length === 1, 'changed_method', '方法已更新或停用，请重新查找。')
    const body = methodInstructions(hits[0]!)
    return JSON.stringify({
      ref,
      preview: body.slice(offset, offset + 4800),
      nextOffset: body.length > offset + 4800 ? offset + 4800 : undefined,
      notice: '仅供查看。未选择此方法，不代表执行授权。',
    })
  }
  const terms = fold(query).split(/\s+/)
  const found = all.filter((m) =>
    terms.every((term) => fold(m.name + ' ' + m.description).includes(term)),
  )
  const rows = found.slice(offset, offset + 12)
  return JSON.stringify({
    total: found.length,
    results: rows.map((m) => ({
      name: m.name,
      revision: m.revision,
      description: m.description.slice(0, 200),
      ref: refFor(m),
    })),
    nextOffset: offset + rows.length < found.length ? offset + rows.length : undefined,
  })
}
