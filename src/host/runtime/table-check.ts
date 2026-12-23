import { defineTool } from '@earendil-works/pi-durable'
import { obj, opt, str, int, oneOf, arr } from '@earendil-works/pi-schema'
import {
  describeSelection,
  operators,
  type Selection,
  type TableCheck,
} from '../../protocol/analysis.ts'
import type { Artifact, Turn, Resource } from '../../protocol/views.ts'
import { deliverableEdition } from '../../protocol/delivery.ts'
import { turnFiles } from '../../protocol/revisions.ts'
import { artifactsFor } from '../queries.ts'
import { acceptedTurn, makeText } from '../files/actions.ts'
import { namedResults } from '../files/coediting.ts'
import { changesTo, materialUse, openedFiles, pinned, requireCurrent } from '../files/inputs.ts'
import { readResource, validName } from '../files/resources.ts'
import { parseTable } from '../files/tables.ts'
import { delimited, difference, select } from '../files/select.ts'
import { check } from '../errors.ts'
import { stable, type Store } from '../store.ts'
import type { Work, Job } from '../work.ts'
import { jobFor } from './bindings.ts'

export const tableHint =
  '筛选、换列或按键关联后交付 CSV/TSV，用 select_rows 指定来源、列序和全部条件。它按原表计算并读回核对，无需手抄。'
const table = (name: string) => /\.(?:csv|tsv|xlsx)$/i.test(name)
const textTable = (name: string) => /\.(?:csv|tsv)$/i.test(name)
const use = (turn: Turn, r: Resource) => materialUse(r, pinned(turn, r) ? 'snapshot' : 'current')
const parse = (db: Store, file: Resource, sheet?: string) =>
  parseTable(file.name, readResource(db, file), sheet, true)

function sources(db: Store, t: Turn) {
  const attachments = new Set(turnFiles(t))
  return openedFiles(db, t).filter((r) => table(r.name) && (r.rootId || attachments.has(r.id)))
}
function input(db: Store, t: Turn, source: string) {
  const allowed = sources(db, t)
  const id = /^#?\d+$/.test(source) ? turnFiles(t)[Number(source.replace(/^#/, '')) - 1] : undefined
  const matches = allowed.filter(
    (r) => r.id === source || r.id === id || r.path === source || r.name === source,
  )
  check(
    matches.length === 1,
    'bad_source',
    '请用 read_material 读原表，source 用已读相对路径、材料 ID 或附件编号。',
  )
  return matches[0]!
}
function checkVersion(file: Artifact, t: Turn) {
  const latest = file.editions.at(-1)!
  check(
    file.taskId === t.taskId &&
      !file.original &&
      !file.derivedFrom &&
      !latest.preparedFor &&
      !latest.programSignature &&
      deliverableEdition(latest, t),
    'wrong_version',
    '只能核对此轮新生成的独立表格。不可替换人工版本、其他轮的成果、原件或准备稿。',
  )
  return latest
}
export function checkFor(t: Turn, file: Artifact) {
  return t.tableChecks?.findLast(
    (r) =>
      r.artifactId === file.id &&
      r.attempt === t.attempt &&
      r.revision === t.revision &&
      r.version === file.version &&
      r.hash === file.editions.at(-1)?.resource.hash,
  )
}

export function tableProblem(db: Store, t: Turn, file: Artifact) {
  if (!textTable(file.name) || file.original || file.derivedFrom) return
  const latest = file.editions.at(-1)!
  if (!deliverableEdition(latest, t) || latest.preparedFor || latest.programSignature) return
  const proof = checkFor(t, file)
  if (proof) {
    const refs = [proof.sourceId, ...(proof.joinedId ? [proof.joinedId] : [])]
    const changed = changesTo(
      db,
      refs.map((id) => use(t, db.require('resources', id))),
      t.taskId,
    )
    if (changed.length) return '来源' + changed.join('、') + '，请按最新版本重新核对。'
    return proof.result === 'matched' ? undefined : proof.detail
  }
  // A new edition voids its old proof. Avoid imposing a row projection on
  // unrelated writing, unstructured material, or an analysis workbook.
  if (t.tableChecks?.some((p) => p.artifactId === file.id)) return '改稿后尚未重新核对记录。'
  if (t.model === 'workbench' || t.originals?.length || t.prerequisite || t.review?.status === 'passed')
    return
  const inputs = sources(db, t).filter((f) => f.id !== latest.resource.id)
  if (!inputs.length) return
  try {
    const head = parse(db, latest.resource)[0] ?? []
    for (const input of inputs.slice(0, 8)) {
      const columns = parse(db, input)[0] ?? []
      if (head.length && head.every((h) => columns.includes(h)))
        return '已保存，尚未按来源逐行核对筛选条件和列序。'
    }
  } catch {
    return '无法完整读取表格，记录尚未核对。'
  }
}
export function tableGaps(db: Store, t: Turn) {
  if (
    t.model === 'workbench' ||
    !t.steps.some(
      (s) => s.status === 'done' && ['write_document', 'edit_document', 'select_rows'].includes(s.name),
    )
  )
    return []
  return artifactsFor(db, t.taskId, [t.id]).flatMap((file) => {
    const detail = tableProblem(db, t, file)
    return detail ? [{ name: file.name, version: file.version, artifactId: file.id, detail }] : []
  })
}

type Request = Selection & {
  source: string
  name?: string
  mode?: 'create' | 'check' | 'repair'
  version?: number
}
export function selectRows(work: Work, job: Job, req: Request) {
  const t = acceptedTurn(work, job)
  check(
    !t.originals?.length && !t.reversal && !t.refreshOf,
    'wrong_target',
    '这里只能生成独立成果。修改原件请读取后用 edit_document。',
  )
  const db = work.db
  const { source, name, mode, version, ...selection } = req
  const ref = input(db, t, source)
  const other = selection.join && input(db, t, selection.join.source)
  const uses = [ref, ...(other ? [other] : [])].map((r) => use(t, r))
  requireCurrent(db, uses, t.taskId)
  const expected = select(parse(db, ref, selection.sheet), selection, other && parse(db, other))
  const scope = describeSelection({ ...selection, headers: expected[0]! })
  const sample = JSON.stringify(expected.slice(0, 5)).slice(0, 680)
  const count = expected.length - 1
  if (!name) return '只预览，未生成文件。' + scope + '。共 ' + count + ' 条。开头数据 ' + sample
  check(
    validName(name) === name && textTable(name),
    'bad_format',
    'name 请用独立的 CSV 或 TSV 文件名。',
  )
  let outputs = namedResults(work, t.taskId, name)
  check(outputs.length <= 1, 'ambiguous_file', '请为新交付的表格选用唯一文件名。')
  const old = outputs[0]
  const existing = old && checkVersion(old, t)
  check(mode !== 'check' || existing, 'no_output', '本轮还没有这份成果。生成时请省略 mode。')
  const body = delimited(name, expected)
  const agrees = existing && !difference(expected, parse(db, existing.resource))
  if (mode === 'repair' && !agrees) {
    check(
      old && existing && version === old.version && checkFor(t, old)?.result === 'different',
      'wrong_version',
      '先用 mode=check 核对当前版，再用 mode=repair 和回执上的 version 修正。',
    )
    const proof = checkFor(t, old)!
    check(
      proof.sourceId === ref.id &&
        proof.joinedId === other?.id &&
        stable(proof.selection) === stable(selection),
      'changed_selection',
      '修正条件已变化，请先核对新版条件。',
    )
    makeText(work, job, name, body, old.id, old.version)
  } else if (!old) {
    check(!version && mode !== 'repair', 'no_output', '找不到这份成果，只能新建。')
    makeText(work, job, name, body)
  } else {
    check(
      !version ||
        old.version === version ||
        (mode === 'repair' && agrees && version + 1 === old.version),
      'wrong_version',
      '版本已变，请用 mode=check 重新核对。',
    )
  }
  outputs = namedResults(work, t.taskId, name)
  const file = outputs[0]!
  const latest = checkVersion(file, t)
  const actual = parse(db, latest.resource)
  const mismatch = difference(expected, actual)
  const detail = mismatch ?? '已按所列条件核对表头、行数、顺序和每个单元格。'
  const proof: TableCheck = {
    artifactId: file.id,
    version: file.version,
    hash: latest.resource.hash,
    sourceId: ref.id,
    joinedId: other?.id,
    sourceName: ref.path ?? ref.name,
    selection,
    result: mismatch ? 'different' : 'matched',
    detail,
    expected: count,
    actual: actual.length - 1,
    revision: t.revision,
    attempt: t.attempt,
  }
  requireCurrent(db, uses, t.taskId)
  work.progress(job, (row) => {
    check(row.revision === t.revision, 'changed_turn', '要求已变化，请重新核对。')
    const checks = (row.tableChecks ??= [])
    const last = checks.at(-1)
    if (!last || JSON.stringify(last) !== JSON.stringify(proof)) checks.push(proof)
  })
  return (
    name +
    ' version=' +
    file.version +
    '，依据 ' +
    proof.sourceName +
    '。' +
    scope +
    '。应有 ' +
    count +
    ' 条，读回 ' +
    proof.actual +
    ' 条。' +
    detail +
    (mismatch
      ? ' 条件无误时用相同参数加 mode=repair 和 version=' +
        file.version +
        ' 修正本成果后自动复验，不再新建。'
      : ' 请对照用户要求确认条件齐全。条件有误时先改条件，用 mode=check 再核对。') +
    ' 应有数据开头 ' +
    sample
  )
}

export function tableTool(work: Work) {
  const field = str({ minLength: 1, maxLength: 160 })
  const identifier = str({ minLength: 1, maxLength: 1024 })
  return defineTool({
    name: 'select_rows',
    description:
      '按原表筛选、换列、关联，直接生成 CSV/TSV 并读回核对。source 已读表，columns 按输出顺序列原列名，改名用 headers。filters 全部同时满足，eq 精确相等。默认保持原顺序。join 用 key 关联另一表的唯一 match 列，另一表列用 other. 前缀引用，输出保留原表头，重名用 headers 区分。省略 name 只预览。有同名成果时只核对。仅凭差异回执传 mode=repair 和 version。',
    parameters: obj({
      source: identifier,
      name: opt(field),
      sheet: opt(field),
      columns: arr(field, { minItems: 1, maxItems: 60 }),
      headers: opt(arr(field, { minItems: 1, maxItems: 60 })),
      filters: arr(obj({ column: field, op: oneOf(operators), value: str({ maxLength: 200 }) }), {
        maxItems: 12,
      }),
      orderBy: opt(field),
      order: opt(oneOf(['asc', 'desc', 'numericAsc', 'numericDesc'] as const)),
      join: opt(
        obj({
          source: identifier,
          key: field,
          match: field,
          mode: opt(oneOf(['inner', 'left', 'absent'] as const)),
        }),
      ),
      mode: opt(oneOf(['create', 'check', 'repair'] as const)),
      version: opt(int({ minimum: 1 })),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(args, api, ctx) {
      return {
        output: [{ type: 'text' as const, text: selectRows(work, await jobFor(api, ctx), args) }],
      }
    },
  })
}
