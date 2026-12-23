import { isUtf8 } from 'node:buffer'
import {
  originalCandidate,
  originalLimit,
  encodingProblem,
  newlineProblem,
  originalProblem,
  sizeProblem,
  textDocument as supportedOriginal,
} from '../../protocol/text-file.ts'
import { correctionsOf, turnFiles } from '../../protocol/revisions.ts'
import type { Artifact, Resource, Turn, Task, Outcome, OriginalTarget } from '../../protocol/views.ts'
import { originalRemaining, originalReceipt } from '../../protocol/outcome.ts'
import { digest, type Store } from '../store.ts'
import { check, WorkError } from '../errors.ts'
import { readResource, sourceBytes, stash, scoped } from './resources.ts'
import { chooseLocation, selectedLocation } from './locations.ts'
import { resultHint } from './coediting.ts'
import { mentions, fileReferences, editInstruction } from './mentions.ts'

const refreshTools = new Set([
  'read_material',
  'workspace_files',
  'search_workspace',
  'ask_user',
  'write_document',
  'edit_document',
  'recall',
])
// A targeted refresh quotes the prior instruction to ground a single edit.
// It is never permission to replay its other actions.
export function withinRefresh(t: Turn, tool: string) {
  return !t.refreshOf || !!t.revision || refreshTools.has(tool)
}
export { supportedOriginal }
export function checkOriginal(db: Store, turn: Turn) {
  if (!turn.originalId) return
  const file = db.require('resources', turn.originalId)
  check(
    turn.files.includes(file.id) && originalCandidate(file),
    'invalid_original',
    '请选择来自工作目录且不超过 512 KB 的文本原件。',
  )
}

// An instruction may request a proposal. It never grants permission to install one.
// Only use user instructions, never phrases from a generated answer or file content.
export function originalIntent(turn: Turn) {
  const mode = requestMode(turn)
  return mode === 'copy' ? undefined : mode
}
// A prohibition about one literal file does not cancel an affirmative
// instruction about a different one. Global copy-only requests still win.
function intentText(text: string) {
  if (!/不要|不用|不必|无需|禁止|不许|(?<!分)别|do not |don't /iu.test(text)) return text
  const refs = fileReferences(text)
  if (!refs.some((f) => f.role === 'original')) return text
  for (const ref of refs.reverse()) {
    if (ref.role !== 'exclude') continue
    const negative = [
      ...ref.before.matchAll(/不要|不用|不必|无需|禁止|不许|(?<!分)别|do not |don't /giu),
    ].at(-1)
    if (negative)
      text =
        text.slice(0, ref.index - ref.before.length + negative.index) +
        ' ' +
        text.slice(ref.index + ref.path.length)
  }
  return text
}
// The literal path and a change requested *on that object* are enough to
// track an outstanding proposal. A file mentioned as a reference, a name
// for a new output or a translation example does not grant a write.
function requestedChange(text: string) {
  return fileReferences(text).some(({ role, path, before, index }) => {
    if (role !== 'original' || !supportedOriginal(path)) return false
    const verb = before.split(/[，,。；;\n]/u).at(-1) ?? ''
    if (/(?:翻译|举例|解释|示例|translate|example)\s*[:：]?\s*[「“"']?/iu.test(verb)) return false
    if (/(?:修改|编辑|更新|替换|直接改|\b(?:edit|modify|update))\s*[「“"'\x60]?$/iu.test(verb))
      return true
    const where = text
      .slice(index + path.length)
      .split(/[。；;\n]/u, 1)[0]!
      .replace(
        /(?:不要|禁止|不许|(?<!分)别)\s*(?:直接)?(?:修改|更新|替换|改为|改成|改到|改一下|设置)/gu,
        ' ',
      )
    return (
      /(?:改[为成到]|调[为至到成]|调整[为至到成]|改一下|修改|替换[为成]|更新[为至]|设[为成]|设置[为成])/u.test(
        where,
      ) && !/(?:另存|副本|复制|拷贝|转[换为成]|不要更?改)/u.test(where)
    )
  })
}
function requestMode(turn: Turn) {
  let intent: 'required' | 'optional' | 'copy' | undefined =
    turn.originalId || turn.originals?.some((o) => !o.allowCopy)
      ? 'required'
      : turn.originals?.length
        ? 'optional'
        : undefined
  for (const instruction of [
    turn.text,
    ...correctionsOf(turn)
      .filter((c) => c.state !== 'missed')
      .map((c) => c.text),
  ]) {
    const text = intentText(editInstruction(instruction)).replace(
      /(?:上一次|上次|上轮|之前|刚才)(?:把.{1,16})?写回(?:原件|原文[件档])?(?:之[前后]|的|时)?/gu,
      ' ',
    )
    if (
      /(?:不要|(?<!分)别|不许|不用|无需|禁止|不必|不需要)\s*(?:再|直接)?(?:对(?:原件|原文[档件]|原稿)(?:作|做|进行)?(?:任何)?(?:修改|改动|编辑|替换|更新)|写回(?!其[他它])|(?:覆盖|改动?|修改|更新|动|替换)(?:[^。；，\n]{0,15}(?:原件|原文[档件]|原稿|原路径|原处|\.[a-z][a-z0-9]{0,12}\b)))|(?:只要|只给|只需|只交付)(?:一份)?(?:副本|改稿)|(?:do not|don't|never)\s+(?:edit|write|change|overwrite)\s+(?:the\s+)?(?:original|source|file\b(?!s))|leave (?:the )?original unchanged|\b(?:only (?:provide |return |deliver |save )?(?:a )?copy|copy only)\b/iu.test(
        text,
      )
    ) {
      intent = 'copy'
      continue
    }
    if (
      requestedChange(text) ||
      /(?:写回|原地(?:应用|改|更新|替换|保存|编辑)|就地(?:改|修改|保存|编辑)|(?:覆盖|更新|修改|改动|改(?=(?:这|那|同一|上次|原件|原文|回原|原路))|替换|保存到|应用到|只收|只要|只接受)(?:[^。；，\n]{0,15})?(?:原件|原文件|原路径|原位置|原处|原文档)|(?:原文件|原件|原路径)(?:上|里|中)?(?:直接)?(?:修改|改|保存|生效)|(?:edit|update|modify|save|write|patch|change)\b[^\n.]{0,25}\boriginal\b|\bin[- ]place\b|\bwrite back\b)/iu.test(
        text,
      )
    )
      intent = 'required'
    if (
      intent &&
      intent !== 'copy' &&
      /(?:如果|若|只能|允许|也可|可以)(?:[^。；\n]{0,60})(?:独立改稿|副本|另存)|(?:copy|draft) (?:is )?(?:fine|acceptable)/iu.test(
        text,
      ) &&
      !/(?:不接受|拒收|不要|不收|禁止|不能|不许)[^。；，]{0,12}(?:改稿|副本|另存)/u.test(text)
    )
      intent = 'optional'
  }
  return intent
}

function sources(db: Store, turn: Turn, task: Task) {
  const refs = new Map<string, Resource>()
  const attached = turnFiles(turn)
  for (const r of [
    ...attached.map((id) => db.get('resources', id)),
    ...turn.steps.map((s) => (s.status === 'done' ? s.reading?.resource : undefined)),
  ]) {
    if (
      !r?.rootId ||
      !r.path ||
      (!task.roots.includes(r.rootId) && !attached.includes(r.id)) ||
      !supportedOriginal(r.name) ||
      (turn.originalId && r.id !== turn.originalId)
    )
      continue
    refs.set(r.rootId + '/' + r.path, r)
  }
  const all = [...refs.values()]
  if (turn.originalId) return all
  if (turn.originals?.some((o) => o.requested)) {
    return all.filter((r) =>
      turn.originals!.some((o) => r.path === o.path && (!o.rootId || o.rootId === r.rootId)),
    )
  }
  const instruction =
    correctionsOf(turn).findLast(
      (c) => c.state === 'applied' && fileReferences(c.text).some((r) => supportedOriginal(r.path)),
    )?.text ?? turn.text
  const named = all.filter((f) => mentions(instruction, f.path!) || mentions(instruction, f.name))
  return named.length ? named : all
}

// Keep the capability check with one exact snapshot. A new read can
// supply a different result, even when the path stays the same.
export function writeProblem(db: Store, file: Resource) {
  const issue = originalProblem(file)
  if (issue) return issue
  const bytes = readResource(db, file)
  if (!isUtf8(bytes) || bytes.includes(0)) return encodingProblem
  const text = bytes.toString('utf8')
  if (/\r(?!\n)/.test(text) || (text.includes('\r\n') && /(?:^|[^\r])\n/.test(text)))
    return newlineProblem
}
function locate(db: Store, roots: string[], path: string) {
  const matches: { rootId: string; source?: Resource; unavailable?: string }[] = []
  for (const rootId of roots) {
    try {
      const bytes = sourceBytes(db, rootId, path, originalLimit)
      const file = stash(db, path.split('/').at(-1)!, bytes, { rootId, path })
      if (!db.get('resources', file.id)) db.put('resources', file, rootId)
      matches.push({ rootId, source: file })
    } catch (error) {
      if (error instanceof WorkError) {
        if (error.code === 'too_large') matches.push({ rootId, unavailable: sizeProblem })
      } else if (!(error as NodeJS.ErrnoException).code) throw error
    }
  }
  return matches.length === 1 ? matches[0] : undefined
}

// Bind a named path, an explicit choice, or the unambiguous focus of this task.
// A baseline is not proof of a read and cannot be used to author a draft.
export function registerOriginals(db: Store, task: Task, turn: Turn, ask = false) {
  const intent = requestMode(turn)
  if (intent === 'copy') return
  const pending = new Map<string, OriginalTarget>()
  function add(path: string, rootId?: string, source?: Resource, unread = true, unavailable?: string) {
    const key = JSON.stringify([rootId, path])
    if (!pending.has(key))
      pending.set(key, {
        path,
        rootId,
        source,
        unread,
        unavailable: source ? writeProblem(db, source) : unavailable,
        requested: true,
        pendingId: originalKey(turn.taskId, rootId ?? '', path),
        stage: 'missing',
        allowCopy: intent === 'optional',
      })
  }
  const answered = turn.requests.findLast(
    (q) => q.originalSelection && q.answer && q.revision === turn.revision,
  )
  if (answered && !turn.originalId) {
    const choice = selectedLocation(task, answered, answered.answer!)
    if (choice) {
      const found = locate(db, [choice.rootId], choice.path)
      add(choice.path, choice.rootId, found?.source, true, found?.unavailable)
      turn.originals = [...pending.values()]
    }
    return
  }
  if (turn.continueFrom && !turn.originalId && !intent && !turn.required && !turn.reviewScope) {
    const prior = db.require('turns', turn.continueFrom)
    for (const issue of prior.outcome?.remaining ?? []) {
      if (issue.kind !== 'edit' || !issue.reference) continue
      const before = issue.turnId ? db.get('turns', issue.turnId) : prior
      const item = before?.originals?.find((o) => (o.source?.id ?? o.pendingId) === issue.reference)
      const path = item?.source?.path ?? item?.path
      const root = item?.source?.rootId ?? item?.rootId
      if (item?.stage !== 'missing' || !path) continue
      const roots = root ? task.roots.filter((id) => id === root) : task.roots
      const found = locate(db, roots, path)
      add(path, root ?? found?.rootId, found?.source, true, found?.unavailable)
    }
  }
  if (intent) {
    const text = [
      turn.text,
      ...correctionsOf(turn)
        .filter((c) => c.state !== 'missed')
        .map((c) => c.text),
    ].join('\n')
    const attached = turnFiles(turn)
      .map((id) => db.require('resources', id))
      .filter((f) => f.path && f.rootId && supportedOriginal(f.name))
    const refs = fileReferences(
      text,
      (path) =>
        attached.some((f) => f.path === path) ||
        task.roots.some((id) => {
          try {
            scoped(db.require('roots', id), path)
            return true
          } catch {
            return false
          }
        }),
    )
    const input = new Set(
      refs
        .filter((r) => r.role === 'input' || r.role === 'exclude' || r.role === 'output')
        .map((r) => r.path),
    )
    const excluded = new Set(refs.filter((r) => r.role === 'exclude').map((r) => r.path))
    const paths = refs.filter((r) => !excluded.has(r.path) && (!r.role || r.role === 'original'))
    const named = attached.filter((f) =>
      turn.originalId
        ? f.id === turn.originalId
        : paths.some((r) => r.path === f.path || r.path === f.name) ||
          (!input.has(f.path!) &&
            !input.has(f.name) &&
            (mentions(text, f.path!) || mentions(text, f.name))),
    )
    for (const file of named) add(file.path!, file.rootId, file, false)
    if (!turn.originalId && task.roots.length) {
      for (const { path } of paths) {
        if (!supportedOriginal(path) || named.some((f) => f.name === path || f.path === path)) continue
        const matches = task.roots.flatMap((rootId) => {
          const found = locate(db, [rootId], path)
          return found ? [{ ...found, path }] : []
        })
        if (matches.length > 1 && ask && paths.length === 1) return chooseLocation(db, matches, turn)
        const found = matches.length === 1 ? matches[0] : undefined
        add(
          path,
          found?.rootId ?? (task.roots.length === 1 ? task.roots[0] : undefined),
          found?.source,
          true,
          found?.unavailable,
        )
      }
    }
    if (
      !pending.size &&
      (attached.length === 1 || /(?:分别|所有|每份|全部|两份|\bboth\b|\beach\b)/iu.test(text))
    )
      for (const f of attached)
        if (!input.has(f.path!) && !input.has(f.name)) add(f.path!, f.rootId, f, false)
    if (!pending.size && !refs.length && !turnFiles(turn).length && !turn.originalId) {
      const previous =
        turn.locations?.filter((f) => supportedOriginal(f.path) && task.roots.includes(f.rootId)) ?? []
      const chosen = previous.filter((f) => f.original)
      const candidates = chosen.length ? chosen : previous
      const all = /(?:分别|所有|每份|全部|两份|\bboth\b|\beach\b)/iu.test(text)
      if (candidates.length > 1 && !all && ask) return chooseLocation(db, candidates, turn)
      if (all || candidates.length === 1)
        for (const { path, rootId } of candidates) {
          const current = locate(db, [rootId], path)
          add(path, rootId, current?.source, true, current?.unavailable)
        }
    }
  }
  if (pending.size) turn.originals = [...pending.values()]
}

export function readOriginal(db: Store, turn: Turn, target: string) {
  const opened = sources(db, turn, db.require('tasks', turn.taskId))
  const exact = opened.filter((r) => r.id === target || r.path === target)
  const hits = exact.length ? exact : opened.filter((r) => r.name === target)
  check(
    hits.length <= 1 &&
      (exact.length ||
        (turn.originals?.filter((o) => o.path?.split('/').at(-1) === target).length ?? 0) < 2),
    'ambiguous_file',
    '有多份同名原件，请用完整相对路径或材料 ID。',
  )
  if (!hits.length)
    throw new WorkError(
      'unread_original',
      '请先用 read_material 读取要改的原件。target 传返回的材料 ID 或完整相对路径。' +
        resultHint(db, turn.taskId),
    )
  const ref = hits[0]!
  check(draftSource(db, turn, ref.name, ref.id), 'wrong_original', '原件不属于这次修改。')
  return ref
}
export function draftSource(db: Store, turn: Turn, name: string, target?: string) {
  const intent = requestMode(turn)
  if (intent === 'copy' || (!intent && !target) || !supportedOriginal(name)) {
    check(!target, 'wrong_original', '本轮没有该原件的写回要求。请只传成果名。')
    return
  }
  const refs = sources(db, turn, db.require('tasks', turn.taskId)).filter((r) => r.name === name)
  const options =
    turn.originals?.filter((o) => (o.path ?? o.source?.path)?.split('/').at(-1) === name) ?? []
  if (!target && (options.length > 1 || refs.length > 1))
    throw new WorkError(
      'ambiguous_file',
      '有同名原件。target 请填完整相对路径或已读材料 ID，分别提交。' +
        JSON.stringify(options.map((o) => o.path)),
    )
  const exact = refs.filter((r) => r.id === target || r.path === target)
  const hits = target
    ? exact.length
      ? exact
      : refs.filter((r) => r.name === target && options.length < 2)
    : refs
  if (target || options.length)
    check(
      hits.length === 1,
      'unread_original',
      '请先用 read_material 读取对应原件，target 填该相对路径或材料 ID。',
    )
  const chosen = hits[0]
  if (chosen) {
    const issue = writeProblem(db, chosen)
    if (issue) {
      if (!target && options.length === 1) return
      throw new WorkError('bad_text', issue + ' 请说明限制并询问是否接受副本，不要更换路径反复提交。')
    }
  }
  const proposed =
    !intent || (intent === 'optional' && !turn.originalId && !turn.originals?.some((o) => o.requested))
  if (proposed && chosen?.rootId && chosen.path) {
    // A person can describe an edit without saying "write back". The
    // agent may propose an edit to a referenced source. Only a human can
    // install it, and a suggestion must never clear an existing obligation.
    const request = [
      turn.text,
      ...correctionsOf(turn)
        .filter((c) => c.state !== 'missed')
        .map((c) => c.text),
    ].join('\n')
    const open = db.get('editTargets', originalKey(turn.taskId, chosen.rootId, chosen.path))
    check(
      (turnFiles(turn).includes(chosen.id) ||
        mentions(request, chosen.path) ||
        (turn.locations?.filter((p) => p.original).length === 1 &&
          turn.locations.some(
            (p) => p.original && p.rootId === chosen.rootId && p.path === chosen.path,
          ))) &&
        !open?.detail,
      'wrong_original',
      '请仅对用户提到的原件提出改稿，已有待办请从上次工作继续。',
    )
  }
  return chosen
}

function rememberCopy(db: Store, turn: Turn, result: Artifact) {
  const copies = (turn.copies ??= [])
  if (copies.some((file) => file.artifactId === result.id)) return
  copies.push({ name: result.name, artifactId: result.id })
  db.turn(turn)
}

export function bindDraft(db: Store, turn: Turn, result: Artifact, source?: Resource) {
  const intent = requestMode(turn) ?? (source ? 'optional' : undefined)
  if (!intent || !supportedOriginal(result.name)) return
  if (
    intent === 'copy' ||
    (!source &&
      intent === 'optional' &&
      turnFiles(turn).some((id) => db.get('resources', id)?.name === result.name))
  )
    return rememberCopy(db, turn, result)
  if (!source) {
    const options = turn.originals?.filter((o) => o.path?.split('/').at(-1) === result.name)
    if (options?.length !== 1) return
    const item = options[0]!
    if (item.stage !== 'missing') return
    const ref = sources(db, turn, db.require('tasks', turn.taskId)).find(
      (f) => f.rootId === item.rootId && f.path === item.path,
    )
    const issue = ref && writeProblem(db, ref)
    if (!issue) return
    // A separately saved alternative is never installable. The owner
    // can accept this exact edition, or keep the original request open.
    Object.assign(item, {
      stage: 'draft',
      source: ref,
      artifactId: result.id,
      unread: false,
      unavailable: issue,
    })
    db.turn(turn)
    return
  }
  const rows = (turn.originals ??= [])
  const item = rows.find(
    (o) =>
      o.source?.id === source.id ||
      (o.path === source.path && (!o.rootId || o.rootId === source.rootId)),
  )
  check(
    !item?.artifactId || item.artifactId === result.id,
    'result_exists',
    '已生成这个原件的改稿，请先读取成果再编辑。',
  )
  const draft: OriginalTarget = {
    path: source.path,
    rootId: source.rootId,
    source,
    artifactId: result.id,
    stage: 'draft',
    allowCopy: intent === 'optional',
  }
  if (item) Object.assign(item, draft, { unread: false, unavailable: undefined })
  else rows.push(draft)
  db.turn(turn)
}

export function checkDrafts(db: Store, task: Task, turn: Turn) {
  const intent = originalIntent(turn)
  if (!intent) return
  const refs = sources(db, turn, task)
  for (const item of turn.originals ?? []) {
    if (item.stage !== 'missing') continue
    const candidates = refs.filter(
      (r) => r.path === item.path && (!item.rootId || r.rootId === item.rootId),
    )
    if (candidates.length === 1)
      Object.assign(item, {
        source: candidates[0],
        unread: false,
        rootId: candidates[0]!.rootId,
        unavailable: writeProblem(db, candidates[0]!),
      })
  }
  if (
    !turn.originals?.some((o) => o.requested) &&
    refs.length > 1 &&
    /(?:分别|逐份|每份|所有|全部|两份都|各自|\bboth\b|\beach\b|\ball\b)/iu.test(turn.text)
  ) {
    for (const file of refs) {
      if (turn.originals?.some((o) => o.source?.id === file.id)) continue
      ;(turn.originals ??= []).push({ source: file, stage: 'missing', allowCopy: false })
    }
  }
  if (turn.originals?.length) return
  const uploads = turnFiles(turn)
    .map((id) => db.get('resources', id))
    .filter((r): r is Resource => !!r && !r.rootId && supportedOriginal(r.name))
  if (intent === 'optional' && turn.copies?.length) return
  if (intent === 'optional' && !refs.length && !uploads.length && !task.roots.length) return
  turn.originals = [
    {
      source:
        refs.length === 1 ? refs[0] : !refs.length && uploads.length === 1 ? uploads[0] : undefined,
      stage: 'missing',
      allowCopy: false,
    },
  ]
}

// One actionable draft per task and path. Keep its exact snapshot and turn for
// approvals even after unrelated messages move it outside the current page.
export function originalKey(taskId: string, rootId: string, path: string) {
  return digest(JSON.stringify([taskId, rootId, path]))
}

export function syncOriginals(db: Store, turn: Turn, newDraft = false) {
  for (const target of turn.originals ?? []) {
    const file = target.source
    const path = file?.path ?? target.path
    if (!path) continue
    const id = originalKey(turn.taskId, file?.rootId ?? target.rootId ?? '', path)
    const placeholder = originalKey(turn.taskId, '', path)
    if (placeholder !== id && newDraft) db.remove('editTargets', placeholder)
    const prev = db.get('editTargets', id)
    if (!newDraft && prev && prev.turnId !== turn.id) continue
    const remaining = originalRemaining(target)
    // Keep the latest settled proposal too. A stale browser tab cannot resurrect an older draft.
    db.put(
      'editTargets',
      {
        id,
        turnId: turn.id,
        sourceId: file?.id ?? id,
        detail: remaining?.detail,
        translations: remaining?.translations,
        receipt: originalReceipt(turn.id, target),
      },
      turn.taskId,
      remaining ? 'open' : 'closed',
    )
  }
}

export function includeOriginals(db: Store, turn: Turn, outcome: Outcome) {
  for (const row of db.list(
    'editTargets',
    "AND parent=? AND (state IS NULL OR state<>'closed') ORDER BY seq",
    turn.taskId,
  )) {
    if (row.turnId === turn.id || !row.detail) continue
    if (row.receipt) (outcome.originals ??= []).push(row.receipt)
    outcome.remaining.push({
      kind: 'edit',
      reference: row.sourceId,
      detail: row.detail,
      translations: row.translations,
      turnId: row.turnId,
    })
    if (outcome.state === 'replied' || outcome.state === 'delivered') outcome.state = 'partial'
  }
}

// A generated assistant entry has no authority to install a proposal.
// Preserve the substance of a good answer, but never attribute a disk
// operation to it. The separate publication receipt owns subsequent state.
export function unconfirmedOriginal(turn: Turn, text: string) {
  if (turn.reversal || !text || turn.originals?.some((o) => o.installed)) return
  const request = originalIntent(turn)
  const positive =
    /(?:已(?:经)?|成功|完成|刚|现已|直接).{0,36}(?:写回|覆盖原|原地(?:修改|更新|替换)|(?:修改|更新|改好|写入).{0,12}原(?:文[档件]|件|路径))|(?:原件|原文件|原路径).{0,14}(?:已(?:经)?|成功).{0,10}(?:改|修改|更新|写入|保存|替换|覆盖|生效)|(?:写回|覆盖原件|原地修改)(?:了|完成|成功)|\b(?:wrote|written|saved|updated|modified|overwritten|edited|changed)\b.{0,28}\b(?:in[- ]place|back to|original|on disk)\b/iu
  const candidates = text
    .split(/[。！？!?\n]/u)
    .filter(
      (line) =>
        !/(?:并未|未能|还没|不(?:会|能|要)|尚未|未曾|无法|待你|等你|确认后|应用后|尚需|需要你|未写回|没有写回|not yet|did not|cannot|after you)/iu.test(
          line,
        ),
    )
  if (
    !candidates.some((s) => positive.test(s)) &&
    !(
      request &&
      candidates.some((s) =>
        /(?:已(?:经)?|成功).{0,12}(?:搞定|完成|保存|改好|改成|替换|更新|修改|生效)|\b(?:done|successfully saved)\b/iu.test(
          s,
        ),
      )
    )
  )
    return
  if (
    !request &&
    !turn.copies?.length &&
    !turn.locations?.length &&
    !turn.steps.some((s) => s.name === 'write_document' || s.name === 'edit_document')
  )
    return
  const ready = turn.originals
    ?.filter((o) => o.stage === 'draft' && !o.unavailable && o.artifactId)
    .map((o) => o.source?.path ?? o.path)
  if (ready?.length)
    return (
      '已保存改稿「' +
      ready.join('」、「') +
      '」。本轮结束时尚未写回原件，请先查看差异，再决定是否应用。'
    )
  if (
    turn.copies?.length ||
    turn.steps.some((s) => s.status === 'done' && ['write_document', 'edit_document'].includes(s.name))
  )
    return '本轮只保存了工作台中的副本，未写回原件。'
  return '本轮没有已确认的原件写入。请核对文件和路径后继续。'
}
