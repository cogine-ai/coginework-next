import { englishCommand } from '../../protocol/shortcuts.ts'
import { preparingFor } from './prepared.ts'
import { textDocument, originalLimit } from '../../protocol/text-file.ts'
import { readResource } from './resources.ts'
import { readOriginal } from './original-target.ts'
import { isUtf8 } from 'node:buffer'
import { deliverables } from '../../protocol/delivery.ts'
import { turnFiles } from '../../protocol/revisions.ts'
import { yuan as display } from '../../protocol/money.ts'
import type { Artifact, Turn } from '../../protocol/views.ts'
import type { Work, Job } from '../work.ts'
import type { Columns } from './tables.ts'
import { digest, stable } from '../store.ts'
import { filledName, fillForm, report, renderOffice, tabulate } from './documents.ts'
import { checkOutputContent } from './output-content.ts'
import type { RowUse } from './inputs.ts'
import { deliver, canRead, linkFile, draftCopy } from './artifacts.ts'
import { capture, validName, scoped } from './resources.ts'
import {
  patchText,
  proposedEdit,
  officeUpdate,
  editionLabel,
  namedResults,
  resultHint,
  type TextEdit,
} from './coediting.ts'
import { check, WorkError } from '../errors.ts'

export function resourceFor(work: Work, turn: Turn, source: string, readFrom?: Job) {
  const db = work.db
  const n = /^#?\d+$/.test(source) ? Number(source.replace('#', '')) : undefined
  const files = turnFiles(turn)
  if (n && n <= files.length) return db.require('resources', files[n - 1]!)
  if (source && canRead(db, turn.taskId, source)) return db.require('resources', source)
  if (readFrom && source) {
    const direct = db.get('artifacts', source)
    if (direct?.taskId === turn.taskId) return direct.editions.at(-1)!.resource
    // A selected original, including a targeted refresh, identifies an
    // exact snapshot. A draft saved in an earlier turn is a different kind
    // of object even when both are called "notes.md".
    if (turn.originalId && files.includes(turn.originalId)) {
      const ref = db.require('resources', turn.originalId)
      if (
        ref.path === source ||
        (ref.name === source &&
          files.every((id) => id === ref.id || db.require('resources', id).name !== source))
      )
        return ref
    }
    // The task already resolved a live path. A historical result may have
    // exactly the same name. Only its artifactId selects its edition.
    const requested = turn.originals?.filter(
      (o) => o.requested && o.rootId && o.path && (o.path === source || o.source?.name === source),
    )
    const location = requested?.length === 1 ? requested[0] : undefined
    if (
      location?.rootId &&
      location.path &&
      db.require('tasks', turn.taskId).roots.includes(location.rootId) &&
      !files.some((id) => {
        const f = db.require('resources', id)
        return f.name === source && (f.rootId !== location.rootId || f.path !== location.path)
      })
    )
      return taskFile(work, readFrom, location.rootId, location.path)
    const reversal = turn.reversal?.members.find((m) => m.path === source)
    if (reversal) {
      const before = db.require('resources', reversal.sourceId)
      if (before.rootId && before.path === source)
        return taskFile(work, readFrom, before.rootId, source)
    }
    const results = namedResults(work, turn.taskId, source)
    if (results.length) {
      const roots = db.require('tasks', turn.taskId).roots
      const shared = roots.some((id) => {
        try {
          scoped(db.require('roots', id), source)
          return true
        } catch (error) {
          if (error instanceof WorkError && error.code === 'missing_file') return false
          throw error
        }
      })
      check(
        results.length === 1 &&
          !shared &&
          !files.some((id) => db.require('resources', id).name === source),
        'ambiguous_file',
        '有同名资料，请用成果 artifactId 读取最新版，附件用编号，目录文件用 workspace_files。',
      )
      return results[0]!.editions.at(-1)!.resource
    }
  }
  const items = files.map((id) => db.require('resources', id))
  const matching = items.filter(
    (r) => r.name === source || r.path === source || r.id.startsWith(source),
  )
  // Only the reader may capture new bytes. Writers always take an explicit
  // attachment or an immutable reference, never a fresh filesystem lookup.
  if (!matching.length && readFrom && !n && source) {
    const roots = db.require('tasks', turn.taskId).roots
    if (roots.length === 1) return taskFile(work, readFrom, roots[0]!, source)
    check(!roots.length, 'ambiguous_root', '有多个目录。请用 workspace_files 指定 root 和 file。')
    // A follow-up from CLI/MCP has no attachment numbers. Allow an exact,
    // unambiguous name within this task's own library, never a global lookup.
    const earlier = db.list(
      'resources',
      `AND id IN (SELECT json_extract(body,'$.resourceId') FROM items
        WHERE bucket='links' AND parent=? AND state='input')
        AND (json_extract(body,'$.name')=? OR json_extract(body,'$.path')=?) LIMIT 2`,
      turn.taskId,
      source,
      source,
    )
    if (earlier.length === 1) return earlier[0]!
    if (!earlier.length)
      throw new WorkError(
        'missing_file',
        '本任务中未找到该材料。请按文件原名查找。' + resultHint(db, turn.taskId),
        422,
      )
  }
  check(matching.length === 1, 'ambiguous_file', '请选择唯一的附件编号或文件标识', 422)
  return matching[0]!
}

export function taskFile(work: Work, job: Job, rootId: string, path: string) {
  const task = work.db.require('tasks', job.taskId)
  check(task.roots.includes(rootId), 'missing_directory', '请先将此目录添加到本任务', 403)
  const ref = capture(work.db, rootId, path)
  work.db.write(() => linkFile(work.db, task.id, ref))
  return ref
}
export function acceptedTurn(work: Work, job: Job) {
  const turn = work.current(job)
  check(
    turn && turn.status !== 'stopping' && turn.correction?.state !== 'received',
    'stale_plan',
    '本轮要求已变更，请重新检查',
  )
  return turn
}

export async function completeForm(
  work: Work,
  job: Job,
  source: string,
  edits: import('../../protocol/pdf.ts').PdfChange[],
) {
  const turn = acceptedTurn(work, job)
  const input = resourceFor(work, turn, source)
  const { id, hash, name, mime, size } = input
  const data = await fillForm(work.db, input, edits)
  // Incremental PDF writers can include a fresh document identifier on replay.
  const result = deliver(work, job, turn.revision, {
    name: filledName(name),
    kind: 'file',
    bytes: data.file,
    contentKey: digest(
      stable(['pdf.fill', id, [...edits].sort((a, b) => a.key.localeCompare(b.key, 'en'))]),
    ),
    derivedFrom: { resource: { id, hash, name, mime, size } },
  })
  return `已填写并复核 ${data.changed} 个字段，原件保留。成果 ${result.name}，文件 ID ${result.editions[0]!.resource.id}。`
}

export async function makeAnalysis(
  work: Work,
  job: Job,
  source: string,
  spec: import('../../protocol/analysis.ts').Analysis,
) {
  const turn = acceptedTurn(work, job)
  const input = resourceFor(work, turn, source)
  const english =
    turn.outputLanguage === 'en' || (turn.model === 'workbench' && turn.text.trim() === '/analyze')
  const data = await tabulate(work.db, input, spec, english ? 'en' : 'zh-CN')
  const name =
    input.name.replace(/\.[^.]+$/, '').slice(0, 66) + (english ? ' · Summary.xlsx' : ' · 分组统计.xlsx')
  const file = deliver(work, job, turn.revision, {
    name,
    kind: 'analysis',
    bytes: data.file,
    analysis: data.spec,
    contentKey: digest(stable(['analyze_table', input.id, data.spec])),
    derivedFrom: {
      resource: {
        id: input.id,
        hash: input.hash,
        name: input.name,
        size: input.size,
        mime: input.mime,
      },
    },
  })
  const row = (values: (string | number)[]) =>
    '| ' +
    values.map((v) => String(v).replaceAll('|', '\\|').replace(/\s+/g, ' ').slice(0, 100)).join(' | ') +
    ' |'
  return [
    english
      ? 'Included ' +
        data.rows +
        ' of ' +
        data.available +
        (data.available === 1 ? ' row.' : ' rows.') +
        (data.groups.length > 12 ? ' Showing the first 12 groups. Totals include all groups.' : '')
      : '已纳入 ' +
        data.rows +
        ' / ' +
        data.available +
        ' 条记录。' +
        (data.groups.length > 12 ? '仅列出前 12 组，总计包含全部分组。' : ''),
    [
      row(data.labels),
      row(data.labels.map(() => '---')),
      ...data.groups.slice(0, 12).map(row),
      row(data.total),
    ].join('\n'),
    english
      ? 'Created “' +
        file.name +
        '”. Edit values on the Data sheet to recalculate. Source: ' +
        input.hash.slice(0, 10) +
        '.'
      : '已生成「' +
        file.name +
        '」，可在 Data 工作表中修改数值后复算。来源 ' +
        input.hash.slice(0, 10) +
        '。',
  ].join('\n\n')
}

export async function makeReport(
  work: Work,
  job: Job,
  source: string,
  region: string,
  columns?: Columns,
  sheet?: string,
) {
  const turn = acceptedTurn(work, job)
  const input = resourceFor(work, turn, source)
  const scope = region.trim().replace(/^(ALL|全部地区|所有地区|全部)$/i, '')
  const english = englishCommand(turn, '表格')
  const data = await report(work.db, input, scope, columns, sheet, english ? 'en' : 'zh-CN')
  const label = scope || (english ? 'All regions' : '全部地区')
  const name =
    label.replace(/[\\/:*?"<>|]/g, '-').slice(0, 30) + (english ? ' net orders.xlsx' : '净额汇总.xlsx')
  const { id, hash, mime, size } = input
  const a = deliver(work, job, turn.revision, {
    name,
    kind: 'workbook',
    report: data.summary,
    bytes: data.file,
    contentKey: digest(stable(['summarize_table', input.id, scope, columns, sheet])),
    derivedFrom: { resource: { id, hash, mime, size, name: input.name } },
  })
  const row = (name: string, g: typeof data.summary) =>
    `| ${name.replaceAll('|', '\\|').replace(/\s+/g, ' ')} | ${display(g.net)} | ${display(g.gross)} | ${display(g.refund)} | ${g.rows} |`
  const groups = data.groups.slice(0, 15).map((g) => row(g.category, g))
  if (english)
    return [
      '**' +
        label +
        ' net total: ¥' +
        display(data.summary.net) +
        '** across ' +
        data.summary.rows +
        ' orders. Fully refunded orders count toward the order count, gross amount and refunds.' +
        (data.groups.length > 15
          ? ' Only the first 15 categories are shown. Totals include all categories.'
          : ''),
      [
        '| Category | Net (CNY) | Gross (CNY) | Refund (CNY) | Orders |',
        '| --- | ---: | ---: | ---: | ---: |',
        ...groups,
        row('Total', data.summary),
      ].join('\n'),
      'Created “' +
        a.name +
        '”. Edit gross amounts and refunds on the Orders sheet to recalculate the totals. Source: ' +
        (input.path ?? input.name) +
        ' (' +
        input.hash.slice(0, 8) +
        ').',
    ].join('\n\n')
  return [
    `**${label}净额为 ${display(data.summary.net)} 元**，共 ${data.summary.rows} 条记录。全额退款的订单也计入笔数、原金额和退款。` +
      (data.groups.length > 15 ? '仅列出前 15 组，合计包含全部分组。' : ''),
    [
      '| 分类 | 净额（元） | 原金额（元） | 退款（元） | 笔数 |',
      '| --- | ---: | ---: | ---: | ---: |',
      ...groups,
      row('合计', data.summary),
    ].join('\n'),
    `已生成「${a.name}」，明细和分类汇总在同一张 Orders 工作表中，可修改金额和退款后重算。来源为 ${input.path ?? input.name}（${input.hash.slice(0, 8)}）。`,
  ].join('\n\n')
}

function savedDocument(turn: Turn, artifact: Artifact, receipt: string) {
  if (turn.model === 'workbench') return receipt
  const notes = artifact.notes.some((n) => !n.resolved)
    ? ' 若处理了批注，用 respond_notes 记录去向，version 填这份新成果的 ' +
      artifact.version +
      '，noteId 仍用原批注编号。'
    : ''
  const guidance = turn.prerequisite?.proof
    ? '\n给用户简要说明文件名和依据，除非对方需要，不列工具名和内部编号。'
    : ''
  return receipt + editionLabel(artifact) + notes + guidance
}

export async function writeDocument(
  work: Work,
  job: Job,
  name: string,
  body: string,
  artifactId?: string,
  version?: number,
  answer?: string,
  target?: string,
  rows?: RowUse[],
) {
  const turn = acceptedTurn(work, job)
  if (!artifactId && name.includes('/')) {
    check(!target || target === name, 'wrong_original', 'target 与原路径不符，请只指定一份原件。')
    target = name
    name = name.split('/').at(-1)!
  }
  check(
    !target || (!artifactId && textDocument(name)),
    'wrong_original',
    'target 只用于初次提交文本原件改稿。',
  )
  const { revision, required } = turn
  name = validName(name)
  if (
    !artifactId &&
    (!name.includes('.') || /\.(md|txt)$/i.test(name)) &&
    !preparingFor(turn) &&
    (required === 'presentation' || required === 'word')
  ) {
    name = name.replace(/\.(md|txt)$/i, '') + (required === 'word' ? '.docx' : '.pptx')
  }
  if (!/\.(docx|pptx)$/i.test(name)) {
    if (!artifactId) return makeText(work, job, name, body, undefined, undefined, target, rows)
    check(work.db.require('artifacts', artifactId).name === name, 'wrong_format', '请保留成果的名称')
    return editDocument(work, job, artifactId, version, body, answer, rows)
  }
  const format = /\.pptx$/i.test(name) ? 'pptx' : 'docx'
  let derivedFrom
  if (artifactId) {
    const { file, base, protect } = officeUpdate(work, job, turn, artifactId, version)
    check(file.name === name, 'wrong_format', '请保留成果的名称')
    if (protect) {
      check(answer, 'edit_conflict', '原件已有人修改，已保留。请核对后决定是否另存建议。')
      if (answer !== '另存建议副本') return '已保留当前稿，没有重新生成。'
      const copy = draftCopy(file, base.version)
      name = copy.name
      derivedFrom = copy.derivedFrom
      artifactId = undefined
      version = undefined
    } else version = base.version
  }
  const preparedFor = preparingFor(turn)?.id
  const bytes = await renderOffice(name, Buffer.from(body), format)
  const artifact = deliver(work, job, revision, {
    kind: 'office',
    preparedFor,
    rows,
    name,
    bytes,
    artifactId,
    version,
    derivedFrom,
    contentKey: digest(
      stable([
        'office',
        format,
        body,
        ...(derivedFrom ? [derivedFrom.artifactId, derivedFrom.version] : []),
      ]),
    ),
  })
  const receipt = englishCommand(turn, '笔记')
    ? 'Created “' + artifact.name + '” (v' + artifact.version + '). Open it to edit or download.'
    : `已生成「${artifact.name}」第 ${artifact.version} 版，可查看、编辑或下载。`
  return savedDocument(turn, artifact, receipt)
}

/** Apply exact replacements to immutable source bytes. Installation, conflict
 * checks and undo are shared with whole-document proposals. */
export function patchOriginal(work: Work, job: Job, target: string, edits: TextEdit[]) {
  const turn = acceptedTurn(work, job)
  const file = readOriginal(work.db, turn, target)
  const bytes = readResource(work.db, file)
  check(
    isUtf8(bytes) && !bytes.includes(0),
    'bad_text',
    '原件不是 UTF-8 文本。请保留原件，询问是否另存。',
  )
  const original = bytes.toString()
  check(
    !/\r(?!\n)/.test(original) && (!original.includes('\r\n') || !/(?:^|[^\r])\n/.test(original)),
    'mixed_newlines',
    '原件换行格式不一致，请保留原件。',
  )
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const line = (s: string) => s.replace(/\r?\n/g, eol)
  const body = patchText(
    original,
    edits.map(({ before, after }) => ({ before: line(before), after: line(after) })),
  )
  check(Buffer.byteLength(body) <= originalLimit, 'large_patch', '修改后超过 512 KB，请减少改动。')
  return makeText(work, job, file.name, body, undefined, undefined, file.id, undefined, true)
}

export function editDocument(
  work: Work,
  job: Job,
  id: string,
  version: number | undefined,
  edits: string | TextEdit[],
  answer?: string,
  rows?: RowUse[],
) {
  const turn = acceptedTurn(work, job)
  const { file, base, proposed, merged, latest, tip } = proposedEdit(
    work,
    job,
    turn,
    id,
    version,
    edits,
  )
  if (answer) {
    if (answer !== '另存建议副本') return '本次修改没有写入，保留当前稿。用户回应：' + answer
    const draft = draftCopy(file, base.version)
    const saved = deliver(work, job, turn.revision, {
      name: draft.name,
      kind: draft.kind,
      derivedFrom: draft.derivedFrom,
      bytes: Buffer.from(proposed),
      contentKey: digest(stable([file.id, base.version, proposed])),
    })
    return '按用户决定另存建议，现稿未改。' + editionLabel(saved)
  }
  check(merged !== undefined, 'edit_conflict', '该位置已变化，请保留现稿并告知用户。' + tip)
  // A repeated tool call can arrive after a successful save, before the
  // model sees its receipt. The last edition must still belong to this run.
  const current = file.editions.at(-1)!
  if (
    merged === latest &&
    current.turnId === turn.id &&
    current.attempt === turn.attempt &&
    current.revision === turn.revision
  )
    return `本轮已保存到第 ${file.version} 版，内容一致，未重复保存。` + editionLabel(file)
  const receipt = makeText(work, job, file.name, merged, id, file.version, undefined, rows)
  return base.version === file.version
    ? receipt
    : `读取的是第 ${base.version} 版，已合并第 ${file.version} 版中的改动。` + receipt
}

export function makeText(
  work: Work,
  job: Job,
  name: string,
  body: string,
  artifactId?: string,
  version?: number,
  target?: string,
  rows?: RowUse[],
  exactPatch?: true,
) {
  const turn = acceptedTurn(work, job)
  name = validName(name)
  const wrong = /\.(xlsx?|xlsm|ods)$/i.test(name)
    ? 'workbook'
    : /\.pdf$/i.test(name)
      ? 'pdf'
      : undefined
  if (wrong) {
    // Keep the user's explicit target intact. Only an actual failed file
    // operation can opt plain chat into this turn's delivery check.
    work.progress(job, (t) => {
      t.rejectedFormat = wrong
    })
    throw new WorkError(
      'wrong_writer',
      'write_document 无法创建这个格式，文件未保存。' +
        deliverables[wrong].hint +
        '请使用对应工具，不能把文本改名当作原件。',
      422,
    )
  }
  check(body.trim() && body.length <= 600000, 'bad_document', '请提供 60 万字以内的正文', 422)
  if (!textDocument(name)) {
    check(
      !/\.[a-z][a-z0-9]{0,14}$/i.test(name),
      'unsupported_document',
      '文件未保存。请选择支持的文本扩展名，Word 用 .docx，演示用 .pptx。',
      422,
    )
    name += '.md'
  }
  const bytes = Buffer.from(body)
  checkOutputContent(name, bytes)
  const artifact = deliver(work, job, turn.revision, {
    name,
    kind: /\.md$/i.test(name) ? 'markdown' : 'text',
    bytes,
    target,
    preparedFor: preparingFor(turn)?.id,
    rows,
    exactPatch,
    artifactId,
    version,
  })
  const receipt = englishCommand(turn, '笔记')
    ? 'Saved “' + artifact.name + '” (v' + artifact.version + ').'
    : `已保存「${artifact.name}」第 ${artifact.version} 版。`
  const proposal = work.current(job)?.originals?.find((t) => t.artifactId === artifact.id)
  if (proposal?.unavailable)
    return (
      receipt + ' 这是单独保存的副本。' + proposal.unavailable + '原件未改。' + editionLabel(artifact)
    )
  if (proposal)
    return (
      (proposal.source?.path ?? '') +
      ' 改稿已备好，原件尚未改变。工作台已提供审阅与应用按钮，无需再调用工具询问是否写回。请说明改动与当前状态。' +
      editionLabel(artifact)
    )
  return savedDocument(turn, artifact, receipt)
}
