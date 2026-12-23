import { withAdoptions, resultEdition } from './adoptions.ts'
import type { Artifact, Edition, ExpectedFile, Outcome, Turn } from '../../protocol/views.ts'
import { editionOf, matches } from '../../protocol/delivery.ts'
import { outputDetail } from '../../protocol/outcome.ts'
import { turnFiles } from '../../protocol/revisions.ts'
import { digest, type Store } from '../store.ts'
import { artifactsFor } from '../queries.ts'
import { preceding } from '../continuation.ts'
import { fileReferences, mentions } from './mentions.ts'
import { changesTo } from './inputs.ts'
import { textDocument } from '../../protocol/text-file.ts'
import { originalIntent } from './original-target.ts'

function namedOutputs(db: Store, turn: Turn, text: string) {
  const names = new Set<string>()
  const inputs = turnFiles(turn).map((id) => db.require('resources', id))
  for (const { path, role } of fileReferences(text)) {
    if (role !== 'output') continue
    const name = path.replace(/^out\//, '')
    if (name.includes('/') || inputs.some((f) => f.name === name) || /\.(?:mjs|sh|cjs)$/i.test(name))
      continue
    names.add(name)
  }
  return names
}

// Bind only an explicitly quoted whole document to a single named text
// destination. Quoted labels, examples and values in conditions are not a
// whole-document contract. Only the fingerprint travels with the target.
function verbatimOutput(text: string, name: string, previous?: string) {
  const preserve = /(?:原样|逐字|原封不动|一字不改|保留原文|\bverbatim\b|word for word)/iu
  if (!/\.(?:md|txt)$/iu.test(name) || (!previous && !preserve.test(text))) return
  const pattern = /“[^“”]+”|「[^「」]+」|"[^"]+"|`[^`]+`/gu
  const request = text
    .replace(pattern, ' ')
    .replace(/(?:不要|别|不用|无需|do not|don't)\s*(?:改写|翻译|润色|rewrite|translate)/giu, ' ')
  if (
    /(?:不用|不要|别|无需|不必|不需要|禁止|不|do not|don't)\s*(?:原样|逐字|保留原文|原封不动|照抄|copy)|改写|翻译|附上|另加|追加|加工|润色|作为标题|rewrite|translate|append/iu.test(
      request,
    )
  )
    return
  const quotes = [...text.matchAll(pattern)].filter((m) => m[0].slice(1, -1) !== name)
  if (!quotes.length) return previous
  if (quotes.length !== 1 || !preserve.test(request)) return
  const quote = quotes[0]!
  const end = quote.index + quote[0].length
  const ref = fileReferences(text).find((r) => r.path === name && r.role === 'output' && r.index >= end)
  if (!ref) return
  const binding = text.slice(end, ref.index).trim()
  if (
    !/^(?:(?:原样|逐字|原封不动|一字不改)?\s*(?:保存|写入|存入|写到|写成|另存|复制)(?:到|为|成)?|(?:verbatim\s+)?(?:as|to|into))$/iu.test(
      binding,
    )
  )
    return
  return digest(quote[0].slice(1, -1))
}

export function registerOutputs(db: Store, turn: Turn, revised = false) {
  if (turn.model === 'workbench') return
  if (turn.refreshOf && !revised) {
    delete turn.expected
    return
  }
  if (revised && turn.correction?.required === null) {
    delete turn.expected
    return
  }
  const current = revised ? turn.correction!.text : turn.text
  const names = namedOutputs(db, turn, current)
  const prev = revised ? turn : preceding(db, turn.taskId)
  const prior = !revised && turn.continueFrom ? db.get('turns', turn.continueFrom) : undefined
  const updating =
    revised ||
    (!!prev &&
      /(?:再改|改成|改为|修改|更新|更正|替换|都改|重写|\b(?:revise|change|update|replace|edit)\b)/iu.test(
        current,
      ))
  const scope = new Map<string, ExpectedFile>()
  if (prior)
    for (const { target } of db.list('outputTargets', "AND parent=? AND state='open'", turn.taskId))
      scope.set(target.name, { ...target })
  if (revised && turn.correction?.required === undefined) {
    for (const f of turn.expected ?? []) scope.set(f.name, { ...f, state: 'pending' })
  }
  const [pending] = scope.values()
  const program =
    !!turn.skill &&
    /(?:运行|执行|调用|程序|脚本|\b(?:run|execute|script)\b)/iu.test(turn.text + '\n' + current)
  for (const name of names) scope.set(name, { name, state: 'pending', program })
  if (
    updating &&
    (!originalIntent(turn) || names.size || revised) &&
    prev &&
    (!revised || turn.correction?.required === undefined)
  ) {
    const files = artifactsFor(db, turn.taskId, [prev.id]).filter(
      (a) =>
        !a.original &&
        (!turn.required || matches(turn.required, a)) &&
        a.editions.some((e) => e.turnId === prev.id && e.attempt === prev.attempt),
    )
    const selected = files.filter((a) => mentions(current, a.name))
    const all = /全部|每份|都|所有|两份|一起|统一|\ball\b|\bboth\b|\beach\b/iu.test(current)
    if (selected.length && !all && /只|仅|\bonly\b/iu.test(current)) scope.clear()
    for (const a of selected.length && !all
      ? selected
      : revised || all || files.length === 1
        ? files
        : []) {
      if (names.size && !names.has(a.name) && !all) continue
      scope.set(a.name, {
        name: a.name,
        artifactId: a.id,
        after: a.version,
        program: !!a.editions.at(-1)?.programSignature && program,
        state: 'pending',
      })
    }
  }
  if (scope.size === 1) {
    const [output] = scope.values()
    if (output && !output.program && !output.artifactId) {
      const inherited = pending?.name === output.name ? pending.verbatimHash : undefined
      const hash = verbatimOutput(current, output.name, inherited)
      if (hash) output.verbatimHash = hash
      else delete output.verbatimHash
    }
  }
  if (scope.size)
    turn.expected = [...scope.values()].map((f) => ({ ...f, id: outputKey(turn.taskId, f.name) }))
  else delete turn.expected
}

export function targetMatches(f: ExpectedFile, a: Artifact, e: Edition) {
  return (
    f.name === a.name &&
    (!f.artifactId || f.artifactId === a.id) &&
    e.version > (f.after ?? 0) &&
    (!f.verbatimHash || f.verbatimHash === e.resource.hash) &&
    (!f.program || !!e.programSignature)
  )
}

// Give the model one operation per named output. An existing edition,
// a new result and a proposed change to a directory file are distinct.
export function outputInstruction(f: ExpectedFile) {
  const name = JSON.stringify(f.name)
  if (f.verbatimHash)
    return (
      name +
      ' 用 write_document 新建，body 逐字复制用户引号内的原文。保留标点、空格和换行，不加外层引号或标题。'
    )
  if (f.program) return name + ' 需要程序运行回执。'
  if (f.artifactId)
    return (
      name + ' 修改已有成果，先用 read_material 读 artifactId=' + f.artifactId + '，按读到的版本编辑。'
    )
  if (/\.json$/i.test(f.name))
    return (
      '新建成果 ' +
      name +
      '，用 write_document 传 name 和 JSON 全文 body。保留用户指定的键名、类型与范围。若要整体结果且未指定嵌套，每个指定字段直接放在根对象，明细不能代替汇总。要求逐项复算时，按这些字段给 calculate 传 file 和 at（/字段名）。'
    )
  if (textDocument(f.name) || /\.(docx|pptx)$/i.test(f.name))
    return '新建成果 ' + name + '，用 write_document 传 name 和 body，不需要原件或已有文件编号。'
  return '新建成果 ' + name + '，使用对应格式的交付工具。'
}

// Before finalizing a turn the agent gets one chance to fill only real gaps.
// It can choose any route. Only current editions, never the model's claims,
// count as evidence, and an ambiguous external operation must not be replayed.
export function missingDeliveries(db: Store, t: Turn) {
  const gaps = (t.originals ?? [])
    .filter((o) => o.stage === 'missing' && o.path && !o.unavailable)
    .map((o) => o.path + '（先读原件，再用 edit_document 的 target 指定该路径）')
  if (t.expected?.length) {
    const current = withAdoptions(db, t, artifactsFor(db, t.taskId, [t.id]))
    for (const f of t.expected) {
      if (
        f.state === 'cancelled' ||
        current.some((a) => {
          const e = resultEdition(t, a)
          return !!e && targetMatches(f, a, e) && e.resource.size
        })
      )
        continue
      gaps.push(outputDetail(f) + ' ' + outputInstruction(f))
    }
  }
  return gaps
}

export function outputKey(taskId: string, name: string) {
  return digest(JSON.stringify([taskId, 'output', name]))
}

// A targeted re-read must not re-run other work. If another named result
// actually used stale data, keep its last version and leave a separate gap.
// This runs after verification so the active agent never gets asked to fill it.
export function affectedOutputs(db: Store, turn: Turn) {
  if (!turn.refreshOf || turn.revision) return
  const prior = db.require('turns', turn.refreshOf.turnId)
  for (const target of prior.expected ?? []) {
    if (!target.id || !target.artifactId || target.state !== 'verified') continue
    if (db.get('outputTargets', target.id)?.turnId !== prior.id) continue
    const latest = db.get('artifacts', target.artifactId)?.editions.at(-1)
    if (!latest || !editionOf(latest, prior)) continue
    const stale = changesTo(db, latest.inputs, turn.taskId)
    if (!stale.length) continue
    ;(turn.expected ??= []).push({ ...target, state: 'pending', after: latest.version, stale })
  }
}

export function syncOutputs(db: Store, turn: Turn) {
  for (const target of turn.expected ?? []) {
    const id = outputKey(turn.taskId, target.name)
    db.put(
      'outputTargets',
      { id, turnId: turn.id, target },
      turn.taskId,
      target.state === 'pending' ? 'open' : 'closed',
    )
  }
}

export function includeOutputs(db: Store, turn: Turn, outcome: Outcome) {
  for (const { turnId, target } of db.list(
    'outputTargets',
    "AND parent=? AND state='open' ORDER BY seq",
    turn.taskId,
  )) {
    if (turnId === turn.id) continue
    outcome.remaining.push({
      kind: 'output',
      turnId,
      detail: outputDetail(target),
      translations: { en: { detail: outputDetail(target, 'en') } },
      reference: target.id,
    })
    if (outcome.state === 'delivered' || outcome.state === 'replied') outcome.state = 'partial'
  }
}
