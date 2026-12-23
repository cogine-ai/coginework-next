import type { Resource, Turn } from '../../protocol/views.ts'
import { correctionsOf } from '../../protocol/revisions.ts'
import { check } from '../errors.ts'
import type { Store } from '../store.ts'
import { parseTable } from './tables.ts'
import { readResource } from './resources.ts'
import { fileReferences, mentions } from './mentions.ts'
import { preparationClause } from './prepared.ts'
import { materialUse, openedFiles, pinned, requireCurrent } from './inputs.ts'

// Route only explicit constraints on producing something. The agent identifies
// the object and the evidence. Neither a file name nor a domain is a policy.
const humanChoice =
  /(?:等我|我.{0,4}(?:选择|选好|选定|答复|确认|同意))(?:后|完)?(?:再|才)|(?:先问我|ask me first)/iu
const separate = /[。！？；\n;!?]|\.(?=\s)|[，,](?=\s*(?:只有|仅在|仅当|除非|only if|only after))/iu

export function conditionalOutput(text: string) {
  // Waiting for a person and waiting for evidence can be independent.
  // A question must not mask another clause about a required original.
  if (humanChoice.test(text) && !/凭据|依据|原件|proof|evidence/iu.test(text))
    return text.split(separate).some((part) => !humanChoice.test(part) && requiresEvidence(part))
  return requiresEvidence(text)
}

function requiresEvidence(text: string) {
  if (
    !/(?:只有|仅在|除非|否则|前提|才能|才可)/u.test(text) &&
    /(?:仅|只)(?:需|要)?(?:查|读|看|答|说|告诉|回答|回复).{0,40}(?:不需要?|无需|不用|不要).{0,5}文件/u.test(
      text,
    )
  )
    return false
  if (
    /\b(?:write|generate|create|issue|deliver|export|produce)\b/iu.test(text) &&
    /\b(?:only (?:if|when|after|once(?=\s+[a-z]))|unless|until|(?:do not|don't|must not).{0,80}without)\b/iu.test(
      text,
    )
  )
    return true
  if (
    !/(?:只有|仅在|只在|仅当|除非|否则|前提|若|如果|等同一|等[^。！？\n]{1,80}[”」’]再|没有|缺(?:少)?|没(?:有|找到|依据)|未(?:经|有|满足|通过|收到|核实|找到|确认).{0,12}(?:前|就|则)|不合|不足|不符|不齐|查不到|找不到|后才|才能)/u.test(
      text,
    )
  )
    return false
  // Qualify the production verb in its own clause. A filename elsewhere
  // cannot turn "omit a title if absent" into a gate on the entire file.
  const action =
    /(别|不要|不能|不许|不可|禁止|暂不|不得|不准|才(?:可以|能|可|允许|准)?|(?:只有|仅在|只在|仅当)[^。！？\n]{1,160}?(?:[时后][，,]?|[，,])\s*(?:请)?|等[^。！？\n]{1,80}?再)\s*(?:先|再|直接|擅自|提前)?(出具|出|生成|做|写|创建|制作|导出|交付|开具|打印|发放|提供|保存)/gu
  for (const match of text.matchAll(action)) {
    const object = text
      .slice(match.index + match[0].length)
      .trimStart()
      .split(/[，。！？；,!?;\n]/u, 1)[0]!
    if (/^(?:入|进|到).*(?:原件|原文件)$/u.test(object)) continue
    if (/(?:字段|[这那]一?[列行]|标题|单元格)$/u.test(object)) continue
    if (/\.[a-z][a-z0-9]{0,11}\b|文件|附件|成品|单据|凭证/iu.test(object)) return true
    if (!/^(?:做|写|提供)$/u.test(match[2]!)) return true
    if (!object) continue
    if (/^(?:才|仅|只有|只在|等)/u.test(match[1]!)) return true
    if (
      /^(?:一份|整份)|(?:单|条|表|稿|卡|件|报告|文档|清单|通知|证明|收据)$/u.test(object) &&
      !/^入/u.test(object)
    )
      return true
  }
  return false
}

// Narrow a hold only when the user names both the separate preparation
// and the protected deliverable. A model declaration alone cannot exempt
// an output. An unnamed hold, a method or a shared name stays conservative.
function separatePreparation(turn: Turn, request: string) {
  if (request !== (turn.correction?.text ?? turn.text)) return
  const clause = preparationClause(request)
  if (!clause || conditionalOutput(clause.goal)) return
  const { goal, rest } = clause
  const conditions = rest.split(separate).filter(conditionalOutput)
  if (
    !conditions.length ||
    conditions.some(
      (line) =>
        /任何文件|所有文件|全部文件|所有成果|any files?|all files?/iu.test(line) ||
        !fileReferences(line).some(
          (r) => r.role === 'output' && turn.expected?.some((f) => f.name === r.path),
        ),
    )
  )
    return
  const names = fileReferences(goal).flatMap(({ role, path }) =>
    role === 'output' &&
    !mentions(rest, path) &&
    turn.expected?.some((f) => f.name === path && !f.artifactId && f.state === 'pending')
      ? [path]
      : [],
  )
  if (names.length) return { request: rest, independentDrafts: [...new Set(names)] }
}

export function independentDraft(t: Turn, name: unknown) {
  return typeof name === 'string' && !!t.prerequisite?.independentDrafts?.includes(name)
}

export function registerPrerequisite(db: Store, turn: Turn) {
  if (turn.model === 'workbench') return
  if (turn.reviewScope) return
  const prior = turn.continueFrom ? db.get('turns', turn.continueFrom) : undefined
  const continuing =
    prior?.prerequisite &&
    !prior.verified &&
    (!prior.expected?.length || prior.expected.some((f) => f.state === 'pending'))
  let request = continuing ? prior.prerequisite!.request : undefined
  const trial = turn.methodTrial
  const instructions = trial
    ? db.get('turns', trial.turnId)?.requests.find((q) => q.id === trial.requestId)?.methodChange?.draft
        .instructions
    : db.get('plans', turn.id)?.method?.instructions
  // The invocation can be as short as "use this method". Read only the
  // selected revision or the specific proposal being tried, never the library.
  const method = instructions && conditionalOutput(instructions) ? instructions : undefined
  for (const [index, current] of [turn.text, ...correctionsOf(turn).map((c) => c.text)].entries()) {
    // "And also" preserves the active evidence. "Replace the condition"
    // removes it before applying a new one. A veto of that replacement
    // ("do not cancel") must not silently drop a method constraint.
    const reset =
      (request || method) &&
      /(?:取消|不再需要|去掉|替换|取代)(?:之前的?|原来的?|原有的?|这个|原|旧的?|方法中的?|方法里的?)?(?:前提|条件|限制|交付要求)|(?:原有|原来|原|旧)的?(?:前提|条件|限制|交付要求)(?:改为|换成|作废)|\b(?:drop|remove|replace|cancel) (?:that |the |this |old |previous )*(?:condition|requirement)\b/iu.exec(
        current,
      )
    const clearing =
      reset &&
      !/(?:不要|别|不必|不用|不许|无需|不能|暂不|不|do not|don't|never)\s*$/iu.test(
        current.slice(0, reset.index),
      )
    if (clearing) request = undefined
    const adding =
      !!request &&
      /(?:再加|新增|增加|额外|同时还|补充(?:一|个|条件)|保留原|另外还|in addition|also require|add (?:a|another) (?:condition|requirement))/iu.test(
        current,
      )
    const selected = index === 0 && !clearing ? method : undefined
    if (selected || conditionalOutput(current) || (adding && literals(current).length)) {
      request = [...new Set([adding ? request : undefined, selected, current].filter(Boolean))].join(
        '\n',
      )
    }
  }
  if (turn.correction?.required === null) request = undefined
  if (request) turn.prerequisite = separatePreparation(turn, request) ?? { request }
  else delete turn.prerequisite
  for (const f of turn.expected ?? []) {
    if (request && !independentDraft(turn, f.name)) f.awaitingEvidence = true
    else delete f.awaitingEvidence
  }
}

export const outputTools = new Set([
  'write_document',
  'edit_document',
  'create_poster',
  'replace_photo',
  'create_cut',
  'replace_clip',
  'fill_pdf',
  'analyze_table',
  'select_rows',
  'summarize_table',
])

export function awaitingEvidence(t: Turn) {
  return !!t.prerequisite && !t.prerequisite.proof
}

// Samples are plain conversation text. They never receive a file ID, a
// download, an edition, or a completed output receipt before verification.
export function wantsSample(turn: Turn) {
  const current = turn.correction?.text ?? turn.text
  const text = turn.prerequisite?.independentDrafts ? turn.prerequisite.request : current
  if (
    /(?:不要|不用|禁止|别|不需要|无需).{0,10}(?:草稿|样稿|样张|预览)|\b(?:no|without) (?:draft|preview)/iu.test(
      text,
    )
  )
    return false
  return /(?:先|可以|想|允许|只|请).{0,14}(?:样稿|样张|草稿|预览)|\b(?:show|give|see|allow|preview)\b.{0,30}\b(?:draft|preview|sample)\b/iu.test(
    text,
  )
}

export function prerequisiteHint(turn: Turn) {
  if (!awaitingEvidence(turn)) return ''
  const original =
    turn.continueFrom && turn.prerequisite?.request !== turn.text
      ? '原交付条件（仅供核对）' + JSON.stringify(turn.prerequisite?.request.slice(0, 2800)) + '\n'
      : ''
  return (
    original +
    (turn.prerequisite?.independentDrafts
      ? '等人回答时可先写用户单独指定的准备稿 ' +
        JSON.stringify(turn.prerequisite.independentDrafts) +
        '。答复本身不代替其余文件的交付依据。原单已确定对象时，简短说明还缺哪份凭据，无需让用户改选其他对象。\n'
      : '') +
    (wantsSample(turn)
      ? '用户明确要先看样稿。缺少凭据时，在本轮文字答复里给出可核对的样稿，缺失处留空，并说明还缺什么。主机会标明样稿，先不生成文件。\n'
      : '') +
    '用户明确规定了交付前提。先核对指定对象和全部条件。缺依据时先不出件。用户只问缺项时，每个缺项只写一句，点明指定对象、所需凭据与现状。省略核对过程，不列备选，不建议破例或换对象。满足时用 check_delivery 传已读凭据、对象标识和要求的值。多项条件须一起传，表格用 field 指定列，用 additional 列出其余条件。核对后才能交付。补件可能是目录中的新文件。\n'
  )
}

type Test = { source: string; value: string; field?: string }
type Witness = Test & {
  keys: string[]
  additional?: (Omit<Test, 'source'> & { source?: string; keys?: string[] })[]
}
type Input = { ref: Resource; turn: Turn }
type RecordRow = { text: string; cells?: string[] }
type Records = { header?: string[]; rows: RecordRow[] }

// A relation is always evaluated on a single physical record. In a table
// the value of one column cannot certify its neighbour.
function records(db: Store, r: Resource): Records {
  const bytes = readResource(db, r)
  if (/\.(?:csv|tsv|xlsx)$/i.test(r.name)) {
    const [header, ...data] = parseTable(r.name, bytes)
    return { header, rows: data.map((cells) => ({ cells, text: cells.join('\t') })) }
  }
  return {
    rows: bytes
      .toString('utf8')
      .split(/[\r\n。；;]/u)
      .map((text) => ({ text })),
  }
}

function originals(db: Store, turn: Turn) {
  const inputs = new Map<string, Input>()
  let cursor: Turn | undefined = turn
  for (let i = 0; cursor && i < 8; i++) {
    if (cursor.taskId !== turn.taskId || cursor.legacy) break
    for (const ref of openedFiles(db, cursor)) {
      if (
        ref.size > 2_000_000 ||
        (!/^(?:text\/|application\/json)/i.test(ref.mime) &&
          !/\.(?:csv|tsv|xlsx|md|txt|jsonl?)$/i.test(ref.name))
      )
        continue
      const key = ref.rootId && ref.path ? JSON.stringify([ref.rootId, ref.path]) : ref.id
      if (
        !inputs.has(key) &&
        !db.list(
          'links',
          "AND parent=? AND state='result' AND json_extract(body,'$.resourceId')=? LIMIT 1",
          turn.taskId,
          ref.id,
        ).length
      )
        inputs.set(key, { ref, turn: cursor })
    }
    cursor = cursor.continueFrom ? db.get('turns', cursor.continueFrom) : undefined
  }
  return [...inputs.values()]
}

function holds(line: string, term: string, anchored = false) {
  const value = term.trim()
  let at = line.indexOf(value)
  while (value && at >= 0 && (!anchored || at === 0)) {
    const before = line.slice(0, at)
    const after = line.slice(at + value.length)
    if (
      !(/[\w-]$/.test(before) && /^[\w-]/.test(value)) &&
      !(/^[\w-]/.test(after) && /[\w-]$/.test(value)) &&
      !/(?:未|不|非|无|拒|未能|禁止|取消|并非|尚未|不是|不得|不可|\bnot|\bno)[\s"'“「]*$/iu.test(
        before,
      ) &&
      !/^(?:失败|不符|无效|作废|取消|撤回|未通过)/u.test(after)
    )
      return true
    at = line.indexOf(value, at + 1)
  }
  return false
}

// Retain explicit quoted requirements. The agent supplies the actual
// predicates, including any which cannot be inferred from the wording.
function literals(request: string) {
  const prefix = request.split(/才(?:可|能|准|允许)|否则/u, 1)[0]!
  if (/或者|任选|任一|\bor\b/iu.test(prefix)) return []
  const quotes = [
    ...prefix.matchAll(/(?:为|是|等于|显示|\bequals?|\bis)\s*[「“"'‘]([^」”"'’\r\n]{1,80})[」”"'’]/giu),
  ]
  if (quotes.length) return quotes.map((m) => m[1]!)
  if (!/同时|并且|both/iu.test(prefix)) return []
  const parts = prefix.split(/同时|并且|both/iu).at(-1)!
  return [...parts.matchAll(/[「“"'‘]([^」”"'’\r\n]{1,80})[」”"'’]/gu)].map((m) => m[1]!)
}

// Only bind unambiguous, explicitly named fields. The agent still chooses
// which source to check and can provide further predicates on that record.
function quotedFields(header: string[], request: string, checks: Test[]) {
  const required: Test[] = []
  for (const field of new Set(header)) {
    if (!field) continue
    for (const tail of request.split(field).slice(1)) {
      const value =
        /^[」”"’']?\s*(?:为|是|等于|显示|[:：=]|\bis|\bequals?)\s*[「“"'‘]([^」”"'’\r\n]{1,80})[」”"'’]/iu.exec(
          tail,
        )?.[1]
      const test = value && checks.find((t) => t.value === value)
      if (test && !checks.some((t) => t.field === field && t.value === value))
        required.push({ ...test, field })
    }
  }
  return required
}

function fieldHolds(line: string, field: string, value: string) {
  const tail = line.split(field)
  if (tail.length !== 2) return false
  const right = tail[1]!.replace(
    /^[」”"'’]?\s*(?:[:：=]|为|是|等于|显示|\bis\b|\bequals?\b)?\s*[「“"'‘]?/iu,
    '',
  )
  if (/[\p{L}\p{N}]$/u.test(value) && /^[\p{L}\p{N}]/u.test(right.slice(value.length))) return false
  return holds(right, value, true)
}

function words(line: string) {
  return line.split(/[\s，。、,|=：:「」"“”]+/u).filter(Boolean)
}

function keyValue(key: string, label: string) {
  if (!label || !key.startsWith(label)) return key
  const tail = key.slice(label.length)
  return /^[\s:：=]/u.test(tail) ? tail.replace(/^[\s:：=]+/u, '') : key
}

// The agent may supply values in either order. When an original actually
// names a requested key, read its value there. Never borrow it from notes.
function keyColumns(row: RecordRow, header: string[] | undefined, keys: string[], labels: string[]) {
  const result = new Map<string, string>()
  if (!labels.length) return result
  const columns = header ?? words(row.text)
  for (const field of labels) {
    const index = columns.indexOf(field)
    if (!field || index < 0) continue
    if (index !== columns.lastIndexOf(field)) return
    const key = keys.find((k) => {
      const value = keyValue(k, field)
      return row.cells ? row.cells[index]?.trim() === value : fieldHolds(row.text, field, value)
    })
    if (!key || [...result.values()].includes(key)) return
    result.set(field, key)
  }
  return result
}

function confirmed(
  data: Records,
  tests: Test[],
  { keys, labels, request, identifiers, bindings }: ReturnType<typeof resolveChecks>,
) {
  const { header, rows } = data
  const predicates = tests.filter((t) => !identifiers.has(t))
  const fields = new Set(predicates.map((t) => t.field).filter(Boolean))
  const sameValue = new Set(predicates.map((t) => t.value)).size === 1
  const checks = header ? tests.concat(quotedFields(header, request, predicates)) : [...tests]
  // "Both A and B must equal X" is one value with multiple named columns.
  if (header && sameValue && /(?:都|均|皆)(?:须|应|必须)?(?:为|是|等于)|\bboth\b/iu.test(request)) {
    for (const field of header)
      if (
        field &&
        !fields.has(field) &&
        ['“' + field + '”', '「' + field + '」', '"' + field + '"'].some((s) => request.includes(s))
      )
        checks.push({ ...predicates[0]!, field })
  }
  for (const { field } of [...checks, ...bindings])
    if (field && header)
      check(
        header.indexOf(field) >= 0 && header.indexOf(field) === header.lastIndexOf(field),
        'unknown_column',
        '请指定凭据中唯一的列名，未找到「' + field + '」。',
      )
  const satisfies = ({ cells, text }: RecordRow, { field, value }: Test) => {
    if (cells && header)
      return field
        ? cells[header.indexOf(field)]?.trim() === value
        : cells.some((c) => c.trim() === value)
    if (/(?:[（(【\s]|^)(?:作废|已撤销|已撤回|无效|revoked|void)(?:[】）)\s]|$)/iu.test(text))
      return false
    if (!field) return holds(text, value)
    return fieldHolds(text, field, value)
  }
  // A named key belongs to its column on each original. A match in a
  // different column (for example, a person's name) cannot certify it.
  const matches = rows.filter((row) => {
    if (bindings.length) return bindings.every((t) => satisfies(row, t))
    return (
      keys.every((key) =>
        row.cells ? row.cells.some((c) => c.trim() === key) : holds(row.text, key),
      ) && !!keyColumns(row, header, keys, labels)
    )
  })
  const found = matches.filter((row) => checks.every((test) => satisfies(row, test)))
  check(
    found.length,
    'wrong_evidence',
    '凭据同一条记录没有同时满足完整标识和要求的值。请核对原件，缺依据就先不出件。',
  )
  check(
    matches.length === found.length,
    'conflicting_evidence',
    '同一标识下的凭据不一致，请核对是否缺少标识，或向用户确认有效版本。',
  )
  const lines = [...new Set(found.map((row) => row.text))]
  check(lines.length === 1, 'ambiguous_evidence', '多条不同记录都匹配，请补充能区分记录的标识。')
  const record = found[0]!
  if (!header) {
    // "Signed: no, Packed: yes" cannot certify "Signed = yes". Require
    // a visible label even if the caller only supplied the value.
    const implied = quotedFields(words(record.text), request, predicates)
    check(
      implied.every((t) => satisfies(record, t)),
      'wrong_evidence',
      '原文中要求的字段和值没有对应，请核实同一条记录。',
    )
    checks.push(...implied)
  }
  const columns = keyColumns(record, header, keys, labels)
  check(columns, 'mismatched_key', '凭据中的标识和相应列不一致。')
  return { line: record.text, checks, columns }
}

// Do not accept a partial key that hides a different identifier of the
// same family. The material to be certified cannot also identify the target.
function compatible(expected: string, observed: string) {
  const codes = (line: string) => [...line.matchAll(/\b([a-z]+[-_]?)\d[\w-]*/gi)]
  const wanted = codes(expected)
  return codes(observed).every(([code, prefix]) => {
    const relevant = wanted.filter((m) => m[1] === prefix)
    return !relevant.length || relevant.some((m) => m[0] === code)
  })
}

function resolveChecks(request: string, witness: Witness) {
  const supplied = [...new Set(witness.keys.map((x) => x.trim()))]
  // Some providers repeat the shared identity on every record. Accept
  // redundant keys without another model call, never a different scope.
  for (const [index, part] of (witness.additional ?? []).entries()) {
    if (!part.keys) continue
    const repeated = new Set(part.keys.map((k) => k.trim()))
    check(
      repeated.size === supplied.length && supplied.every((k) => repeated.has(k)),
      'different_keys',
      `additional[${index}].keys 与原单标识不符。各项凭据必须对应同一组完整标识。只在最外层填写 keys，用户答复和要抄写的内容无需放进 additional。`,
    )
  }
  const tests = [witness, ...(witness.additional ?? [])].map((t) => ({
    source: t.source?.trim() || witness.source.trim(),
    value: t.value.trim(),
    field: t.field?.trim(),
  }))
  // An agent may give column names as keys and their values as field/value
  // pairs. Resolve them once across all originals. An inconsistent binding
  // cannot identify a record even when every certificate looks plausible.
  const identifiers = new Set<Test>(tests.filter((t) => t.field && supplied.includes(t.field)))
  const required = new Set(request.split(/\r?\n/u).flatMap(literals))
  if (identifiers.size) {
    const named = new Set([...identifiers].map((t) => t.field))
    const open = supplied.filter((k) => !named.has(k))
    // A provider may omit the field on the first value of a composite key.
    // There must be only one possible pairing on the same source. The
    // actual field/value relationship is still checked on every record.
    if (open.length === 1) {
      const sources = new Set([...identifiers].map((t) => t.source))
      const unlabelled = tests.filter(
        (t) => !t.field && sources.has(t.source) && !required.has(t.value),
      )
      if (unlabelled.length === 1) {
        const item = unlabelled[0]!
        item.field = open[0]!
        identifiers.add(item)
        named.add(item.field)
      }
    }
    check(
      supplied.every((key) => named.has(key)),
      'unbound_key',
      '标识缺少对应的原文值。请把全部实际编号或名称填入 keys，不混用列名与值。',
    )
  }
  const keys = supplied.map((k) => {
    const values = new Set([...identifiers].filter((t) => t.field === k).map((t) => t.value))
    check(values.size <= 1, 'ambiguous_key', '两份材料给出的「' + k + '」不同，请重新核对原件。')
    return values.values().next().value ?? k
  })
  const labels = keyLabels(request, keys)
  // Keep named keys binding on every source. A repeated ID in
  // additional is a local cross-check, never an approval. It must match
  // its own record and cannot displace any of the required predicates.
  const bindings = [...identifiers]
  if (required.size) {
    const bare = new Set(keys.flatMap((k) => [k, ...labels.map((label) => keyValue(k, label))]))
    for (const test of tests)
      if (bare.has(test.value) && !required.has(test.value)) identifiers.add(test)
  }
  const values = [...new Set(tests.filter((t) => !identifiers.has(t)).map((t) => t.value))]
  check(
    values.length &&
      values.every(Boolean) &&
      keys.length &&
      new Set(keys).size === keys.length &&
      keys.every((k) => k && !values.includes(k)),
    'bad_evidence',
    '请分开填写对象标识和要满足的值。',
  )
  const missing = [...required].filter((value) => !values.includes(value))
  check(
    !missing.length,
    'wrong_condition',
    '还需核对交付前提「' +
      missing.join('、') +
      '」。value 只填要求的原文值，不含字段名。字段名另填 field。多项条件用 additional 一次提交，原件缺项就直接说明。',
  )
  return { request, tests, keys, labels, required, identifiers, bindings }
}

function keyLabels(request: string, keys: string[]) {
  // A partial ID may appear unique because the missing dimension was
  // never recorded. Do not infer a joint match from uniqueness alone.
  const composite = /同一(?:个)?([^，。的\n]{1,15}(?:和|与|及|、)[^，。的\n]{1,16})的/u.exec(request)
  let labels: string[] = []
  if (composite) {
    check(keys.length >= 2, 'partial_key', '用户要求同时核对多个标识，请将每项标识分开填入 keys。')
    labels = composite[1]!.split(/[和与及、]/u).map((k) =>
      k
        .trim()
        .replace(/^同一(?:个)?/u, '')
        .replace(/[“”「」"']/gu, ''),
    )
    check(
      !keys.some((k) => labels.includes(k)),
      'unbound_key',
      '请传原单上的具体标识值，只给字段名无法区分对象。',
    )
  }
  return labels
}

// read_material shows both an immutable ID and a file caption. If the
// agent quotes the caption, both halves must identify the same open file.
function refersTo(ref: Resource, source: string) {
  if (ref.id === source) return true
  return [ref.path, ref.name].some(
    (name) =>
      name &&
      (source === name ||
        source === name + ' · ' + ref.id ||
        source === name + ' · ' + ref.hash.slice(0, 10)),
  )
}

function groupChecks(inputs: Input[], tests: Test[]) {
  const bySource = new Map<Input, Test[]>()
  for (const [index, test] of tests.entries()) {
    const [row, ...rest] = inputs.filter(({ ref }) => refersTo(ref, test.source))
    const field = index ? `additional[${index - 1}].source` : 'source'
    check(
      row && !rest.length,
      'missing_evidence',
      field +
        (rest.length
          ? ' 有多份同名原件。只填 read_material 返回的材料 ID。'
          : ' 找不到对应的已读原件。只填完整相对路径或材料 ID，勿拼接。') +
        (index ? 'additional 只列其他交付条件，用户答复和抄到成品的信息请留在正文。' : ''),
    )
    const list = bySource.get(row) ?? []
    list.push(test)
    bySource.set(row, list)
  }
  return bySource
}

function printedDetails(request: string) {
  const fields = request.split(/[。！？；，,\n]/u).flatMap((clause) => {
    if (/(?:不要|不许|不准|不必|不用|无需|禁止|别|不得)/u.test(clause)) return []
    const names =
      /^\s*(?:.{1,32}[上内里中]\s*)?(?:请)?(?:写明|写上?|注明|标明|列出|印上|填入)\s*(.+)$/u.exec(
        clause,
      )?.[1]
    return names
      ? names
          .split(/[、和与及]/u)
          .map((s) => s.trim())
          .filter(Boolean)
      : []
  })
  return (test: Test, line: string) =>
    test.field
      ? fields.includes(test.field)
      : fields.some((field) => fieldHolds(line, field, test.value))
}

export function verifyPrerequisite(db: Store, turn: Turn, witness: Witness) {
  const condition = turn.prerequisite
  check(condition, 'no_condition', '本次没有设置交付前提。')
  const resolved = resolveChecks(condition.request, witness)
  const { tests, keys, labels, required, identifiers } = resolved
  const inputs = originals(db, turn)
  const bySource = groupChecks(inputs, tests)
  const used = new Set(bySource.keys())
  const matched = new Map<string, string>()
  const proofs = [...bySource].map(([row, list]) => {
    const { line, checks, columns } = confirmed(records(db, row.ref), list, resolved)
    for (const [field, key] of columns) {
      check(
        !matched.has(field) || matched.get(field) === key,
        'different_keys',
        '不同凭据上的「' + field + '」不一致。',
      )
      matched.set(field, key)
    }
    // Some providers cite the entire identifying line alongside a literal
    // condition. It was checked against all keys above. It cannot stand in
    // for any of the required values, or make a copy an independent order.
    for (const t of list) {
      if (required.size && !t.field && !required.has(t.value) && t.value === line.trim())
        identifiers.add(t)
    }
    return { line, checks, row }
  })
  const same = (line: string) =>
    keys.every((k) => holds(line, k)) && proofs.every((p) => compatible(line, p.line))
  // The scoped request already contains the current instruction. A name
  // or quote for an independent draft must not identify the protected order.
  const context = [turn.text, ...correctionsOf(turn).map((c) => c.text)]
  if (condition.independentDrafts) context.pop()
  context.push(condition.request)
  let identified = context.some(same)
  let needed = tests
    .filter((t) => !identifiers.has(t) && !context.some((line) => holds(line, t.value)))
    .map((t) => t.value)
  // Do not promote a checked output detail to an independent approval.
  // A label supplied by the agent was checked in confirmed(). Without
  // one, only accept the exact label and its adjacent value in the record.
  const printed = printedDetails(condition.request)

  // The identifying order can also corroborate a detail requested for
  // display. Exclude the actual approval (and byte-identical copies), not
  // every independent original the agent chose to check additionally.
  const claims = new Set(
    proofs.flatMap(({ row, line }) =>
      bySource
        .get(row)!
        .some(
          (test) =>
            !identifiers.has(test) &&
            (!required.size ||
              required.has(test.value) ||
              (!holds(condition.request, test.value) && !printed(test, line))),
        )
        ? [row.ref.hash]
        : [],
    ),
  )
  // Prefer the actual original supplied by the agent, then the sources
  // named by the person. Parallel read completion order has no meaning.
  const mentioned = fileReferences(condition.request).filter(
    (r) => r.role !== 'exclude' && r.role !== 'output',
  )
  const priority = (row: Input) => {
    if (bySource.has(row)) return -1
    const index = mentioned.findIndex(({ path }) => path === (row.ref.path ?? row.ref.name))
    return index < 0 ? mentioned.length : index
  }
  let budget = 4_000_000
  for (const row of inputs.sort((a, b) => priority(a) - priority(b))) {
    if (identified && !needed.length) break
    if (row.ref.size > budget || claims.has(row.ref.hash)) continue
    budget -= row.ref.size
    const { rows, header } = records(db, row.ref)
    const object =
      !identified &&
      rows.some((candidate) => {
        if (!same(candidate.text)) return false
        const seen = keyColumns(candidate, header, keys, labels)
        return (
          seen && [...seen].every(([field, key]) => !matched.has(field) || matched.get(field) === key)
        )
      })
    const rest = needed.filter((value) => !rows.some(({ text }) => holds(text, value)))
    if (object || rest.length !== needed.length) used.add(row)
    identified ||= object
    needed = rest
  }
  check(
    identified && !needed.length,
    'unknown_evidence',
    '请核对用户要求和已读的独立原单，标识须在原单上一起出现。check_delivery 只列必须满足的条件，抄到文件里的其他信息不用填进 additional。不要从待核验的凭据反推对象。',
  )
  const inputsUsed = [...used].map(({ ref, turn }) =>
    materialUse(ref, pinned(turn, ref) ? 'snapshot' : 'current'),
  )
  requireCurrent(db, inputsUsed, turn.taskId)
  // Store the predicates actually checked, including a second column
  // implied by "both". A bare value is redundant beside a named column.
  const facts = proofs.flatMap(({ row, checks }) => {
    const unique = new Map<string, Test>()
    for (const t of checks) {
      if (identifiers.has(t) || (!t.field && checks.some((c) => c.field && c.value === t.value)))
        continue
      unique.set(JSON.stringify([t.field, t.value]), { ...t, source: row.ref.id })
    }
    return [...unique.values()]
  })
  check(facts.length, 'missing_condition', '还没有核对交付条件。')
  return { ...facts[0]!, keys, facts, inputs: inputsUsed }
}

// Keep a truthful receipt in the provider history as well as in the UI.
export function prematureClaim(turn: Turn, text: string) {
  if (!awaitingEvidence(turn)) return
  const prepared = turn.prerequisite?.independentDrafts?.filter((name) =>
    turn.requests.some(
      (q) =>
        q.revision === turn.revision &&
        q.preparation?.history.some((p) => p.drafts?.some((d) => d.name === name && d.artifactId)),
    ),
  )
  const pending = prepared?.length
    ? '已保存准备稿「' + prepared.join('」、「') + '」。正式文件尚未生成，仍需核对交付依据。'
    : undefined
  if (
    /(?:已经?|成功|现已|刚刚)(?:为你|为您|成功|按要求)?(?:生成|写入|写好|保存|导出|交付|制作|创建|出件|完成(?:文件|附件|交付|生成))(?!不了)|(?:下载|打开)(?:文件|附件|链接)|\b(?:created|saved|delivered|generated|attached) (?:the |your )?(?:file|\S+\.\w+)/iu.test(
      text,
    ) &&
    !/(?:尚未|并未|没有|未能|无法|不能|不会|先不|不予|暂不)(?:生成|写入|保存|交付|出件|创建|导出)/u.test(
      text,
    )
  )
    return pending ?? '交付前提还缺可核对的依据，未生成文件。'
  if (wantsSample(turn) && text.trim())
    return '样稿 · 仅供核对，' + (pending ?? '依据尚未齐备，未生成文件。') + '\n\n' + text
}

export function requirePrerequisite(db: Store, turn: Turn, draftName?: unknown) {
  if (!turn.prerequisite || independentDraft(turn, draftName)) return
  check(
    turn.prerequisite.proof,
    'awaiting_evidence',
    '用户要求满足前提才能出件。尚无已核对的依据，未保存文件。缺少依据时直接说明缺什么。',
  )
  requireCurrent(db, turn.prerequisite.proof.inputs, turn.taskId)
}
