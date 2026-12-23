import * as englishWatch from '../../protocol/tables-english.ts'
import { previewWatch } from '../observations.ts'
import { proposedWatch, reminderBody } from './watch-proposal.ts'
import { watchLabel, watchSummary, exampleLabel } from '../../protocol/watch.ts'
import { tableTool, tableHint } from './table-check.ts'
import { followLive } from '../files/locations.ts'
import { expiredDraftInput } from '../files/prepared.ts'
import { adoptDocument, mayAdopt } from '../files/adoptions.ts'
import { approvedMethod, methodProposal } from '../method-changes.ts'
import { compareUpdates, stateTool } from './changes.ts'
import { verifyPrerequisite } from '../files/prerequisites.ts'
import { afterDocumentWrite } from './document-receipt.ts'
import { readResource } from '../files/resources.ts'
import { isPage, maxPageBytes } from '../../protocol/page.ts'
import { pageTool, pointedPage } from './pages.ts'
import { mayResearch } from './research.ts'
import { browseMethods } from '../methods.ts'
import { calculationTool, listComparisonTool, likelyNumbers, numericMaterial } from './computations.ts'
import { decisions, noteSummary, notePage, respondToNotes } from './records.ts'
import { writeProblem } from '../files/original-target.ts'
import { decisionTool } from './decision-tool.ts'
import { decisionIntent } from './judgments.ts'
import { preferenceScope, projectReference } from '../preferences.ts'
import { assistantTools } from './assistant-tools.ts'
import { deliverables, deliveryTarget } from '../../protocol/delivery.ts'
import { recallTurns, excerptOf } from '../search.ts'
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import { analysis, functions, operators } from '../../protocol/analysis.ts'
import { progressFor } from '../goals.ts'
import { turnFiles, correctionText } from '../../protocol/revisions.ts'
import { makePoster, replacePhoto } from '../files/posters.ts'
import { createCut, replaceFootage } from '../files/cuts.ts'
import { obj, opt, str, int, oneOf, arr, bool } from '@earendil-works/pi-schema'
import type { Work, Job } from '../work.ts'
import type { Artifact, Turn } from '../../protocol/views.ts'
import { envelope } from '../../protocol/commands.ts'
import { check } from '../errors.ts'
import { localOwner, digest } from '../store.ts'
import { inputParts } from './input.ts'
import { preferOverview } from './lookup.ts'
import { directoryPage, searchWorkspace } from '../files/workspace-search.ts'
import {
  acceptedTurn,
  makeAnalysis,
  completeForm,
  makeReport,
  writeDocument,
  patchOriginal,
  editDocument,
  resourceFor,
  taskFile,
} from '../files/actions.ts'
import { editionLabel, namedResults, checkConcurrentEdit } from '../files/coediting.ts'
import { querySize } from '../../protocol/material.ts'
import { readExcerpt, type ReadOptions } from '../files/excerpts.ts'
import type { Resource } from '../../protocol/views.ts'
import { jobFor, questionId } from './bindings.ts'
import { output, type Permission } from './hooks.ts'
import type { PiOptions } from './pi.ts'

const sheet = opt(str({ minLength: 1, maxLength: 100, description: 'XLSX 工作表名称，默认首个可见表' }))
const source = str({ description: '本轮附件编号，例如 1，或之前读取过的材料 ID。' })
function currentArtifact(a: Artifact, notes: string) {
  const latest = a.editions.at(-1)!
  const correction = latest.adjustment
  const changes = correction
    ? `用户已复算，第 ${correction.row} 行原金额 ${correction.next.gross}，退款 ${correction.next.refund}，最新总额 ${correction.total} 元。以此版为准，明细用 read_material 核实。`
    : !latest.turnId && a.version > 1
      ? '文件已被用户修改，引用正文前请先读取新版。'
      : ''
  return [editionLabel(a), changes, notes].filter(Boolean).join(' ')
}

function relatedTools(ref: { name: string; mime: string }, turn: Turn) {
  if (turn.originals?.length || turn.skill || turn.reversal || compareUpdates(turn)) return []
  if (turn.prerequisite && /\.(?:csv|tsv|xlsx)$/i.test(ref.name)) return []
  if (ref.mime === 'application/pdf') return ['fill_pdf']
  if (/\.(?:csv|tsv|xlsx)$/i.test(ref.name))
    return decisionIntent(turn)
      ? ['record_decisions']
      : ['select_rows', 'summarize_table', 'analyze_table']
  if (ref.mime.startsWith('image/')) return ['replace_photo', 'create_cut', 'replace_clip']
  return []
}

export function capabilities(work: Work): PiOptions {
  const { db } = work
  async function material(turn: Turn, ref: Resource, options: ReadOptions, addTools: string[]) {
    const requested =
      !!ref.path &&
      turn.originals?.some((o) => o.path === ref.path && (!o.rootId || o.rootId === ref.rootId))
    const problem = requested && writeProblem(db, ref)
    const editing = requested && !problem
    const { text, reading } = await readExcerpt(work, ref, {
      ...options,
      raw: options.raw ?? (editing && !options.sheet && !options.cell),
    })
    if (
      !editing &&
      !turn.prerequisite &&
      !turn.reversal &&
      !turn.changes &&
      !compareUpdates(turn) &&
      !db.require('plans', turn.id).reader &&
      turn.steps.some((s) => s.reading && s.reading.resource.id !== ref.id) &&
      /清单|差异|多出|缺少|比对|核对|清点|对账|compare|differences?|reconcile/iu.test(
        correctionText(turn) || turn.text,
      )
    )
      addTools.push('compare_lists')
    if (turn.prerequisite && turn.revision) addTools.push('check_delivery')
    if (editing) addTools.push('edit_document')
    else {
      const page = isPage(ref.name) || ref.mime === 'text/html'
      // An excerpt may start inside an inline style. Use the immutable source
      // to find the bounds of raw-text elements, without changing what is read.
      const words = page && ref.size <= maxPageBytes ? readResource(db, ref).toString('utf8') : text
      if (numericMaterial(words, page)) addTools.push('calculate')
    }
    const hint = problem
      ? '\n' + problem + ' 请先告知用户，确认是否接受副本。'
      : editing
        ? '\n此原件可用 edit_document 提交局部改稿，target=' +
          JSON.stringify(ref.path) +
          '。只在用户要求时修改，由用户确认应用。'
        : ''
    return {
      ...output(
        ref.path
          ? '材料 ID ' +
              ref.id +
              '\n' +
              text +
              hint +
              (addTools.includes('select_rows') ? '\n' + tableHint : '')
          : text,
      ),
      ...(reading ? { details: { resourceId: reading.resource.id, point: reading.point } } : {}),
    }
  }
  const read = defineTool({
    name: 'read_material',
    description:
      '直接读工作目录相对路径、附件或成果。已知文件名不必先搜索。找特定编号或词语优先用 query。表格还可用 cell 直接读单格。两者不能同时传。offset 从 0 开始，查找时按匹配序号，普通表格按行，正文或单格按 UTF-16 字符。用户限定答复格式或范围时遵照要求，其他情况标明来源与位置。',
    parameters: obj({
      snapshot: opt(
        bool({ description: '按材料 ID 看当时的版本，用于历史比较。读取当前目录时省略。' }),
      ),
      raw: opt(bool({ description: '按原文读文本，保留 CSV 的引号与分隔符，offset 按字符。' })),
      source: str({
        description:
          '附件编号、不可变材料 ID、成果 artifactId（始终取最新版）、唯一成果名称或工作目录内相对路径。',
      }),
      sheet,
      offset: opt(int({ minimum: 0 })),
      query: opt(
        str({
          minLength: 1,
          maxLength: querySize,
          description: '原文关键词，区分大小写，按字面查找。表格仅限所选工作表。',
        }),
      ),
      cell: opt(str({ minLength: 2, maxLength: 9, description: '单元格地址，如 B132。' })),
    }),
    replay: 'safe',
    async execute(args, api, ctx) {
      const job = await jobFor(api, ctx)
      const currentTurn = acceptedTurn(work, job)
      const requested = resourceFor(work, currentTurn, args.source, job)
      const expired = expiredDraftInput(currentTurn, requested.id)
      const live =
        !args.snapshot &&
        (requested.id === args.source || turnFiles(currentTurn).includes(requested.id)) &&
        followLive(currentTurn, requested)
      const ref =
        requested.rootId && requested.path && (expired || live)
          ? taskFile(work, job, requested.rootId, requested.path)
          : requested
      if (ref.mime.startsWith('video/'))
        return {
          ...output(ref.name + ' 为视频素材，可按编号剪辑。没有分析画面或声音。'),
          control: { addTools: ['create_cut', 'replace_clip'] },
        }
      const turn = acceptedTurn(work, job)
      const addTools = relatedTools(ref, turn)
      const result = await material(turn, ref, args, addTools)
      if (ref.id !== requested.id)
        result.output[0]!.text =
          (expired ? '等待答复期间原件换版。' : '原路径内容有变。') +
          '旧编号不再代表当前内容，已从原路径重读。请据此核对受影响的草稿。\n' +
          result.output[0]!.text
      if (!ref.path) {
        const file = namedResults(work, job.taskId, ref.name).find((f) =>
          f.editions.some((e) => e.resource.id === ref.id),
        )
        if (file) {
          const version = file.editions.findLast((e) => e.resource.id === ref.id)!.version
          const current = version === file.version
          const prefix = current
            ? editionLabel(file)
            : '正在读历史副本 version=' +
              version +
              '，最新为 ' +
              editionLabel(file) +
              '，请用 artifactId 重新读。'
          const notes = file.notes.some((n) => !n.resolved)
            ? '批注请按所指版本核对。用 recall 传 artifactId 可查完整原文。'
            : ''
          const canTest =
            current && !file.original && !!file.editions.at(-1)?.turnId && isPage(file.name)
          if (canTest) {
            addTools.push('try_page')
            result.output[0]!.text +=
              '\n可用 try_page 在独立页面复现。用户要求先复现时，先在当前版试用再改，改稿后会重试失败操作。连续操作用 next 放进同一次试用。'
          }
          if (notes) addTools.push('recall', 'respond_notes')
          if (current && mayAdopt(turn, file)) {
            addTools.push('use_document')
            result.output[0]!.text +=
              '\n只有完整读过、正文已经满足要求时，才可用 use_document 引用原文并说明理由，沿用这一版，不重写。'
          }
          result.output[0]!.text = [prefix, notes, result.output[0]!.text].filter(Boolean).join('\n')
          if (file.kind === 'text' || file.kind === 'markdown') addTools.push('edit_document')
        }
      }
      return addTools.length ? { ...result, control: { addTools } } : result
    },
  })
  const fill = defineTool({
    name: 'fill_pdf',
    description:
      '填写 PDF 表单并交付可编辑副本。先 read_material 找到字段。edits 每项的 key 为原字段编号，values 是字符串数组，文本填一项，选择和勾选用对应导出值（选项第一列），不动未指定的字段。不可修改 locked 字段。',
    parameters: obj({
      source,
      edits: arr(
        obj({
          key: str({ minLength: 1, maxLength: 60 }),
          values: arr(str({ maxLength: 4096 }), { minItems: 1, maxItems: 100 }),
        }),
        { minItems: 1, maxItems: 100 },
      ),
    }),
    replay: 'safe',
    async execute(a, api, ctx) {
      return output(await completeForm(work, await jobFor(api, ctx), a.source, a.edits))
    },
  })
  const cursor = opt(str({ maxLength: 64, description: '续页时原样传回上次的 next 值。' }))
  const rootNumber = opt(str({ description: '单个目录可省略，多个目录用从 1 开始的目录编号。' }))
  function selectedRoot(job: Job, key?: string) {
    const task = db.require('tasks', job.taskId)
    if (task.roots.length === 1 && (!key || key === '.' || key === './')) return task.roots[0]!
    const root = task.roots.find((id) => id === key) ?? task.roots[Number(key) - 1]
    check(
      root,
      'unknown_folder',
      task.roots.length === 1
        ? '当前只有一个目录，省略 root 即可。已知文件名直接用 read_material 传 source。'
        : '请按目录编号选择，将 root 设为 1 至 ' + task.roots.length + ' 之间的编号。',
    )
    return root
  }
  const search = defineTool({
    name: 'search_workspace',
    description:
      '只查目录及子目录内的文件正文，不查文件名。query 为要定位的原文字词，忽略大小写。查完整编号用 match=identifier（默认识别字母数字组合的分段编号），只有要搜前缀、子串时用 literal。返回命中文件、首处行号、片段及覆盖范围。续查只需加 cursor。用原文核实命中。',
    parameters: obj({
      root: rootNumber,
      query: str({ minLength: 1, maxLength: querySize }),
      path: opt(str()),
      match: opt(oneOf(['identifier', 'literal'] as const)),
      cursor,
    }),
    replay: 'safe',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const turn = acceptedTurn(work, job)
      const previous = a.cursor
        ? turn.steps.findLast((s) => s.lookup?.next === a.cursor)?.lookup
        : undefined
      const request = correctionText(turn) || turn.text
      const substring =
        /前缀|后缀|子串|开头|结尾|\b(?:prefix|suffix|substring|starts? with|ends? with)\b/i.test(
          request,
        )
      const match = a.match ?? previous?.match ?? (substring ? 'literal' : undefined)
      const result = await searchWorkspace(
        db,
        selectedRoot(job, a.root),
        { ...a, match },
        ctx.abortSignal,
      )
      return { ...output(result.text), details: result.lookup }
    },
  })
  const folder = defineTool({
    name: 'workspace_files',
    description:
      '用 path 列子目录（省略列根目录），search 只筛文件名，列不完时用 cursor 续页。跨文件查正文用 search_workspace。用 file 直接读相对路径，加 search 可检索文件正文。续读用 read_material。',
    parameters: obj({
      root: rootNumber,
      path: opt(str()),
      file: opt(str()),
      cursor,
      search: opt(str({ maxLength: querySize })),
    }),
    replay: 'safe',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const root = selectedRoot(job, a.root)
      if (a.file) {
        check(
          !a.path && !a.cursor,
          'ambiguous_path',
          '打开文件时只传 file，值为从根目录起的完整相对路径。',
        )
        const ref = taskFile(work, job, root, a.file)
        const addTools = ['read_material', ...relatedTools(ref, acceptedTurn(work, job))]
        return {
          ...(await material(acceptedTurn(work, job), ref, { query: a.search || undefined }, addTools)),
          control: { addTools },
        }
      }
      const turn = acceptedTurn(work, job)
      const result = directoryPage(db, root, {
        ...a,
        overview: preferOverview(correctionText(turn) || turn.text),
      })
      return { ...output(result.text), details: result.lookup }
    },
  })
  const summarize = defineTool({
    name: 'summarize_table',
    description:
      '从带表头的 CSV、TSV 或 XLSX 明细生成可下载、可重算的 Excel 净额报表。净额=金额-退款，按分类汇总。可按地区精确筛选。默认自动按中英文表头匹配。生成后不必再调用 write_document。',
    parameters: obj({
      source,
      sheet,
      region: opt(str({ description: '仅筛选这个地区，不限地区则省略' })),
      gross: opt(str({ description: '金额列名' })),
      refund: opt(str({ description: '退款列名' })),
      category: opt(str({ description: '分组列名' })),
      area: opt(str({ description: '地区列名' })),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      return output(
        await makeReport(
          work,
          await jobFor(api, ctx),
          a.source,
          a.region ?? '',
          {
            gross: a.gross,
            refund: a.refund,
            category: a.category,
            region: a.area,
          },
          a.sheet,
        ),
      )
    },
  })
  const column = str({ minLength: 1, maxLength: 160 })
  const analyze = defineTool({
    name: 'analyze_table',
    description:
      '按原表头分析 CSV、TSV、XLSX，交付带公式和明细的 Excel。groupBy 分组列，filters 条件同时满足，默认统计行数。metrics 可按列求和、平均或极值；先逐行乘 multiply 或减 subtract 指定的另一列，再汇总。订单净额专用 summarize_table。',
    parameters: obj({
      source,
      sheet,
      groupBy: opt(arr(column, { maxItems: 2 })),
      filters: opt(
        arr(obj({ column, op: oneOf(operators), value: str({ maxLength: 200 }) }), { maxItems: 4 }),
      ),
      metrics: opt(
        arr(obj({ column, op: oneOf(functions), multiply: opt(column), subtract: opt(column) }), {
          maxItems: 4,
        }),
      ),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute({ source, ...args }, api, ctx) {
      const spec = analysis.safeParse(args)
      check(spec.success, 'bad_analysis', '请核对表头，每项指标最多使用两列')
      return output(await makeAnalysis(work, await jobFor(api, ctx), source, spec.data))
    },
  })
  function editAnswer(job: Job, piTask: number | string) {
    return work
      .current(job)
      ?.requests.find((r) => r.id === questionId(job, piTask) && r.kind === 'question')?.answer
  }
  const edit = defineTool({
    name: 'edit_document',
    description:
      '先用 read_material 读原文。改工作目录原件只传 target（已读路径或材料 ID）和 edits，生成待用户应用的改稿。改成果传 artifactId、version 和 edits。before 原文唯一且不重叠，after 为替换内容，其余由主机保留。',
    parameters: obj({
      target: opt(str({ minLength: 1, maxLength: 1024 })),
      artifactId: opt(str()),
      version: opt(int({ minimum: 1 })),
      edits: arr(
        obj({ before: str({ minLength: 1, maxLength: 32000 }), after: str({ maxLength: 60000 }) }),
        { minItems: 1, maxItems: 32 },
      ),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      if (a.target) {
        check(
          !a.artifactId && a.version === undefined,
          'wrong_original',
          'target 仅用于原件，请勿同时传成果编号或版本。',
        )
        return output(patchOriginal(work, job, a.target, a.edits))
      }
      check(
        a.artifactId && a.version,
        'wrong_base',
        '修改成果请传已读的 artifactId 和 version。修改原件只传 target 和 edits。',
      )
      const receipt = editDocument(
        work,
        job,
        a.artifactId,
        a.version,
        a.edits,
        editAnswer(job, api.taskId),
      )
      return afterDocumentWrite(
        work,
        job,
        receipt,
        db.require('artifacts', a.artifactId).name,
        ctx.abortSignal,
        a.artifactId,
      )
    },
  })
  const write = defineTool({
    name: 'write_document',
    description:
      '仅保存文档、代码、HTML 或 CSV。单文件 HTML 内置资源与脚本，用 localStorage 保存进度，在页面内确认，不用系统弹窗。每次输入独立响应，不要全局限速或吞掉相邻操作。Excel 必须用 summarize_table 或 analyze_table，PDF 表单用 fill_pdf。Word 用 .docx，演示用 .pptx，正文用 Markdown，# 封面，## 分节，支持列表和表格（表头下写 |---|---| 分隔行）。新文件填名称与全文；原件改稿另填 target（已读相对路径或材料 ID）。修改已有文本优先用 edit_document。全文改写先读取成果，再传 artifactId 及已读 version。',
    parameters: obj({
      name: str(),
      body: str(),
      rows: opt(
        arr(
          obj({
            source: str(),
            keys: arr(str({ minLength: 1, maxLength: 100 }), { minItems: 1, maxItems: 100 }),
          }),
          {
            maxItems: 8,
            description:
              '仅依据指定行时，填已读表路径或材料 ID 及首列唯一原值列表。涉及整表或不确定时省略。',
          },
        ),
      ),
      target: opt(
        str({
          description:
            '提议修改用户点名且已读的原件，填相对路径或材料 ID。不会直接写回。新建或只交副本时省略。',
          maxLength: 1024,
        }),
      ),
      artifactId: opt(str()),
      version: opt(int({ minimum: 1 })),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const receipt = await writeDocument(
        work,
        job,
        a.name,
        a.body,
        a.artifactId,
        a.version,
        editAnswer(job, api.taskId),
        a.target,
        a.rows,
      )
      return afterDocumentWrite(work, job, receipt, a.name.trim(), ctx.abortSignal, a.artifactId)
    },
  })
  const canvas = defineTool({
    name: 'create_poster',
    description:
      '创建可编辑的分层海报。用 photos 按顺序传入 1 至 6 张用户指定的图片编号，没有图片时可省略。',
    parameters: obj({
      title: str({ maxLength: 56 }),
      caption: str({ maxLength: 64 }),
      photos: opt(arr(source, { maxItems: 6 })),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const turn = acceptedTurn(work, job)
      return output(
        makePoster(
          work,
          job,
          a.title,
          a.caption,
          a.photos?.map((source) => resourceFor(work, turn, source)),
        ),
      )
    },
  })
  const photo = defineTool({
    name: 'replace_photo',
    description: '只替换海报中的一张图，保留手工排版、其他图片和文字。photo 是图片序号，从 1 开始。',
    parameters: obj({
      artifactId: str(),
      version: int({ minimum: 1 }),
      photo: int({ minimum: 1, maximum: 6 }),
      source,
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      return output(
        replacePhoto(
          work,
          job,
          a.artifactId,
          a.version,
          a.photo,
          resourceFor(work, acceptedTurn(work, job), a.source),
        ),
      )
    },
  })
  const createVideo = defineTool({
    name: 'create_cut',
    description:
      '把已提供的视频、照片按顺序建成可继续编辑的短片工程。每段为素材编号、字幕和毫秒时长，合计最多两分钟。只在用户需要剪辑时调用。',
    parameters: obj({
      title: str({ maxLength: 40 }),
      clips: arr(
        obj({
          source,
          caption: str({ maxLength: 120 }),
          durationMs: int({ minimum: 200, maximum: 60000 }),
        }),
        { minItems: 1, maxItems: 12 },
      ),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const turn = acceptedTurn(work, job)
      const refs = a.clips.map((c) => resourceFor(work, turn, c.source))
      const { message, id } = createCut(
        work,
        job,
        refs,
        a.title,
        a.clips.map((c) => c.caption),
        a.clips.map((c) => c.durationMs),
      )
      return output(message + ' artifactId=' + id + ', version=1')
    },
  })
  const replaceClip = defineTool({
    name: 'replace_clip',
    description:
      '只替换用户点名的一个片段的素材，片段编号从 1 开始。保留每段字幕、音量和时长，新素材从头开始。',
    parameters: obj({
      artifactId: str(),
      version: int({ minimum: 1 }),
      segment: int({ minimum: 1, maximum: 12 }),
      source,
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const turn = acceptedTurn(work, job)
      const ref = resourceFor(work, turn, a.source)
      const updated = replaceFootage(work, job, a.artifactId, a.version, a.segment, ref)
      return output('已替换第 ' + a.segment + ' 段并保留原字幕。工程版本 ' + updated.version)
    },
  })
  const recall = defineTool({
    name: 'recall',
    description:
      '检索本任务用户原话、决定与结论。查未关闭批注的完整原文传 artifactId，可指定版本，不指定则当前版本优先。offset 按返回提示续读。',
    parameters: obj({
      keyword: opt(str({ maxLength: 128 })),
      artifactId: opt(str()),
      version: opt(int({ minimum: 1 })),
      offset: opt(int({ minimum: 0 })),
      includeResolved: opt(bool()),
    }),
    replay: 'safe',
    async execute(args, api, ctx) {
      const job = await jobFor(api, ctx)
      if (args.artifactId)
        return output(notePage(db, job.taskId, { ...args, artifactId: args.artifactId }))
      const keyword = args.keyword ?? ''
      const list = recallTurns(db, job.taskId, keyword)
      const notes = db.list(
        'artifacts',
        "AND parent=? AND json_array_length(body,'$.notes')>0 AND EXISTS (SELECT 1 FROM json_each(body,'$.notes') WHERE instr(lower(json_extract(value,'$.text')),lower(?))>0) ORDER BY touched DESC LIMIT 5",
        job.taskId,
        keyword,
      )
      const result = [
        ...notes.map(
          (a) =>
            editionLabel(a) +
            '\n' +
            notePage(db, job.taskId, { artifactId: a.id, keyword, includeResolved: true }),
        ),
        ...list.map((item) =>
          [
            item.id,
            '用户：' + excerptOf(item.text, keyword, 1300),
            item.correction ? '本轮修订：' + excerptOf(correctionText(item), keyword, 480) : '',
            ...decisions(item).map((f) => f.name + '：' + excerptOf(f.text, keyword, 900)),
            '回答：' + excerptOf(item.reply, keyword, 1500),
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      ].join('\n\n')
      return output(
        result.length > 12000
          ? result.slice(0, 12000) + '\n仅展示部分匹配，请缩小范围。'
          : result || '无匹配原文',
      )
    },
  })
  const respond = defineTool({
    name: 'respond_notes',
    description:
      '对批注记录处理说明。addressed 已在本轮新版修改，question 待人决定，conflict 位置或内容冲突。保留批注供人确认。',
    parameters: obj({
      artifactId: str(),
      version: int({ minimum: 1 }),
      responses: arr(
        obj({
          noteId: str(),
          state: oneOf(['addressed', 'question', 'conflict'] as const),
          reason: str({ minLength: 1, maxLength: 400 }),
        }),
        { minItems: 1, maxItems: 40 },
      ),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      return output(respondToNotes(work, await jobFor(api, ctx), a.artifactId, a.version, a.responses))
    },
  })
  const progress = defineTool({
    name: 'report_progress',
    description:
      '仅在目标任务中，完成本次工作后提交一次进展记录。ready 表示已有依据待用户验收，blocked 表示被阻塞，more 表示有新进展且需要再执行下一步。不要自动宣告用户验收。提交后应简短总结结束本轮。',
    parameters: obj({
      result: oneOf(['more', 'ready', 'blocked'] as const),
      evidence: str({ maxLength: 1200 }),
      next: opt(str({ maxLength: 800 })),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const turn = acceptedTurn(work, job)
      const g = db.require('tasks', job.taskId).goal
      check(g?.state === 'active' && turn.goal?.id === g.id, 'no_goal', '当前没有待推进的目标')
      const record = progressFor(a.result, a.evidence, a.next)
      work.progress(job, (t) => {
        t.goal!.progress = record
      })
      return output('进展已记录。现在简短总结本轮结果并结束。')
    },
  })

  const planFields = {
    name: str({ maxLength: 128 }),
    prompt: str({
      description:
        'mode=reminder 时写给用户的简短通知。沿用原话里要做的具体动作和对象，勿泛化。系统自动附上编号和每条记录的实际触发原因。只写行动，不写原因、条件或查询步骤。其他模式填写本次要完成的独立工作。',
    }),
    mode: opt(oneOf(['reminder', 'work'] as const)),
    attachment: opt(
      int({
        minimum: 1,
        maximum: 24,
        description: '用户指定每次重读的工作目录文件，仅接受本轮附件序号。',
      }),
    ),
  }
  function sourceAt(job: Job, index: unknown, watching: boolean) {
    const files = turnFiles(db.require('turns', job.turnId))
    // An unambiguous attachment still needs a real root, sample and approval.
    const slot = index === undefined && watching && files.length === 1 ? 1 : index
    const ref = typeof slot === 'number' ? files[slot - 1] : undefined
    if (!ref) return
    const file = db.require('resources', ref)
    if (file.rootId && file.path) return { ...file, rootId: file.rootId, path: file.path }
  }
  function scheduleWork(
    job: Job,
    key: string,
    a: {
      name: string
      prompt: string
      mode?: string
      attachment?: number
      cron?: string
      timezone?: string
      onlyChanges?: string
      watch?: unknown
      run_at?: string
    },
  ) {
    const turn = acceptedTurn(work, job)
    const task = db.require('tasks', job.taskId)
    const origin = db.require('plans', turn.id).channel
    if (origin)
      check(
        db.get('channelRoutes', origin.id)?.revision === origin.revision,
        'lost_route',
        '原始渠道已解除',
      )
    const ref = sourceAt(job, a.attachment, !!a.watch)
    const watch = a.watch ? proposedWatch(a.watch, turn).rule : undefined
    check(
      !(a.attachment || a.onlyChanges === 'yes' || a.watch) || ref,
      'missing_source',
      '请从工作目录添加要跟踪的文件',
    )
    const runAt = a.run_at ? Date.parse(a.run_at) : undefined
    if (!a.cron)
      check(
        runAt && Number.isFinite(runAt) && /(Z|[+-]\d\d:\d\d)$/i.test(a.run_at ?? ''),
        'invalid_schedule',
        '请使用含时区的完整日期和时间',
      )
    const cmd = envelope(
      db.identity,
      {
        kind: 'schedule.save',
        routeId: origin?.id,
        revision: 0,
        name: a.name,
        text: a.mode === 'reminder' ? '/提醒 ' + reminderBody(a.prompt, turn, watch) : a.prompt,
        cron: a.cron,
        runAt,
        timezone: a.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        sampleHash: a.watch ? ref?.hash : undefined,
        source: ref
          ? {
              rootId: ref.rootId,
              path: ref.path,
              whenChanged: !!a.watch || a.onlyChanges === 'yes',
              watch,
            }
          : undefined,
        agentId: task.agentId,
        model: a.mode === 'reminder' ? 'workbench' : turn.model,
        enabled: true,
      },
      digest('schedule/' + key),
    )
    const result = work.dispatch(localOwner, cmd)
    return output(
      '已创建计划 ' +
        result.entityId +
        (watch
          ? '\n实际触发条件 · ' + watchLabel(watch) + '。不补发已有记录，未选列的变化不会单独触发。'
          : ''),
    )
  }
  const schedule = defineTool({
    name: 'plan_recurring',
    description:
      '按明确委托创建周期工作，需确认。watch 要填写 mode，提醒选 reminder，交给助手处理选 work。整份文件变化用 onlyChanges=yes。按记录监测必须用 watch，attachment 为本轮工作目录附件序号。先看样本，key 为唯一编号列，where 各条件同时成立。默认只在新满足时触发，不传 alsoOnChange。用户要求忽略的列一律省略。仅明确要求保持符合时某列改变也要重复触发，才附 alsoOnChange 和用户原话。离开条件或记录消失用 event=leave。用原列名。',
    parameters: obj({
      ...planFields,
      cron: str({ description: '五段 Cron 表达式' }),
      timezone: str({ description: 'IANA 时区' }),
      onlyChanges: opt(oneOf(['yes', 'no'] as const)),
      watch: opt(
        obj({
          key: column,
          where: arr(obj({ column, op: oneOf(operators), value: str({ maxLength: 200 }) }), {
            maxItems: 6,
          }),
          alsoOnChange: opt(
            obj({
              columns: arr(column, { minItems: 1, maxItems: 8 }),
              quote: str({
                minLength: 1,
                maxLength: 360,
                description: '用户明确要求这些列变化也要触发的原话，须包含列名。仅新满足时不要传。',
              }),
            }),
          ),
          event: opt(oneOf(['match', 'leave'] as const)),
        }),
      ),
    }),
    executionMode: 'sequential',
    replay: 'safe',
    async execute(a, api, ctx) {
      return scheduleWork(await jobFor(api, ctx), String(api.taskId), a)
    },
  })
  const once = defineTool({
    name: 'plan_once',
    description: '按用户明确委托计划一次工作。提醒使用 reminder，无需模型执行。需要用户确认。',
    parameters: obj({
      ...planFields,
      run_at: str({ description: '含时区偏移的 ISO 8601 时间，例如 2027-02-25T14:30:00+08:00' }),
    }),
    executionMode: 'sequential',
    replay: 'safe',
    async execute(a, api, ctx) {
      return scheduleWork(await jobFor(api, ctx), String(api.taskId), a)
    },
  })
  function ownerPlan(job: Job) {
    const t = acceptedTurn(work, job)
    const plan = db.require('plans', t.id)
    check(plan.authorized, 'not_authorized', '只能从主机的对话中主动保存')
    return { agentId: db.require('tasks', job.taskId).agentId, revision: plan.agentRevision }
  }
  const remember = defineTool({
    name: 'remember_preference',
    description:
      '只有用户明确要求记住时才保存。引用用户原话中的做法，保留变量，不要代入项目文件里的具体值。scope 选 project（单目录省略 rootId，多目录用唯一目录名或 ID）、task 或 assistant。日期边界用 expires（含当日 YYYY-MM-DD）。临时指令、样本和凭据不保存。修订时用 replaces 指定同一范围原句。需用户确认。',
    parameters: obj({
      preference: str({ minLength: 1, maxLength: 600 }),
      scope: opt(oneOf(['project', 'task', 'assistant'] as const)),
      rootId: opt(str({ maxLength: 100 })),
      expires: opt(str({ maxLength: 10 })),
      replaces: opt(str({ minLength: 1, maxLength: 600 })),
    }),
    executionMode: 'sequential',
    replay: 'safe',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      const result = work.dispatch(
        localOwner,
        envelope(
          db.identity,
          {
            kind: 'agent.preference',
            ...ownerPlan(job),
            taskId: job.taskId,
            turnId: job.turnId,
            ...a,
            rootId: projectReference(db, db.require('tasks', job.taskId), a.rootId),
          },
          digest('preference/' + api.taskId),
        ),
      )
      return output('已按确认范围保存偏好。版本 ' + result.revision + '。可以在助手设置中撤回。')
    },
  })
  const method = defineTool({
    name: 'save_method',
    description:
      '用户明确要求复用或更新正在用的方法时，提供完整新版。提炼可重复的步骤、输入和核对标准，去除本次资料、临时要求和具体数据。确认后仅保存在当前助手的方法库，须由用户选用。',
    parameters: obj({
      name: str({ minLength: 1, maxLength: 64 }),
      description: str({ maxLength: 160 }),
      instructions: str({ minLength: 1, maxLength: 2800 }),
    }),
    executionMode: 'sequential',
    replay: 'safe',
    async execute(a, api, ctx) {
      const job = await jobFor(api, ctx)
      ownerPlan(job)
      const id = questionId(job, api.taskId)
      const command = approvedMethod(db, acceptedTurn(work, job), id, a)
      const result = work.dispatch(
        localOwner,
        envelope(db.identity, command, digest(JSON.stringify([job.turnId, id, command]))),
        (receipt) => {
          // Commit the method and its acknowledgement in one transaction.
          const t = acceptedTurn(work, job)
          const change = t.requests.find((q) => q.id === id)?.methodChange
          check(change && receipt.entityId && receipt.revision, 'stale_plan', '方法提议已更改。')
          change.saved = { id: receipt.entityId, name: command.name, revision: receipt.revision }
          delete t.methodGap
          db.turn(t)
        },
      )
      return output(
        (command.methodId ? '已更新' : '已保存') +
          '「' +
          command.name +
          '」第 ' +
          result.revision +
          ' 版，下次选择时生效。',
      )
    },
  })
  const more = defineTool({
    name: 'more_tools',
    description:
      '按需展开。workspace 读材料、查目录，ask 提问，research 委派查证，calculate 验算或比对，schedule 安排计划，design 海报，tables 表格，documents 编辑、交付文档和网页。能直接回答时不用展开。',
    parameters: obj({
      group: oneOf([
        'workspace',
        'ask',
        'schedule',
        'design',
        'tables',
        'documents',
        'calculate',
        'research',
      ] as const),
    }),
    replay: 'safe',
    async execute({ group }, api, ctx) {
      if (group === 'research') {
        const t = acceptedTurn(work, await jobFor(api, ctx))
        check(mayResearch(work, t), 'no_delegation', '请在当前任务内自行查证。')
      }
      const addTools = {
        workspace: ['read_material', 'workspace_files', 'search_workspace'],
        ask: ['ask_user'],
        research: ['delegate_research'],
        calculate: ['calculate', 'compare_lists'],
        schedule: ['plan_once', 'plan_recurring'],
        design: ['create_poster', 'replace_photo'],
        tables: ['select_rows', 'summarize_table', 'analyze_table', 'record_decisions'],
        documents: ['write_document', 'edit_document'],
      }[group]
      return { ...output('已展开 ' + addTools.join('、')), control: { addTools } }
    },
  })
  const methods = defineTool({
    name: 'find_methods',
    description:
      '查本助手已启用的用户方法。按名称或用途查询，留空浏览，传 ref 预览该版的说明，不会执行。',
    parameters: obj({
      query: opt(str({ maxLength: 160 })),
      ref: opt(str({ maxLength: 80 })),
      offset: opt(int({ minimum: 0 })),
    }),
    replay: 'safe',
    async execute(a, api, ctx) {
      return output(browseMethods(db, acceptedTurn(work, await jobFor(api, ctx)), a))
    },
  })
  const proofSource = str({ minLength: 1, maxLength: 1024 })
  const proofValue = str({ minLength: 1, maxLength: 140 })
  const proofKeys = arr(str({ minLength: 1, maxLength: 120 }), { minItems: 1, maxItems: 12 })
  const confirmDelivery = defineTool({
    name: 'check_delivery',
    description:
      '核对完整交付前提。source 填凭据路径或材料 ID，keys 填对象全部标识，value 填要求的原文值。表格用 field 指定列名，additional 只补充条件，沿用全部 keys，省略 source 即同一条记录。缺证直接说明，不猜或代选。',
    parameters: obj({
      source: proofSource,
      keys: proofKeys,
      value: proofValue,
      field: opt(proofValue),
      additional: opt(
        arr(
          obj({
            source: opt(proofSource),
            field: opt(proofValue),
            value: proofValue,
            keys: opt(proofKeys),
          }),
          {
            maxItems: 11,
          },
        ),
      ),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(args, api, ctx) {
      const job = await jobFor(api, ctx)
      const turn = acceptedTurn(work, job)
      const proof = verifyPrerequisite(db, turn, args)
      work.progress(job, (t) => {
        check(t.prerequisite && t.revision === turn.revision, 'stale_plan', '交付要求已更改。')
        t.prerequisite.proof = proof
        for (const f of t.expected ?? []) delete f.awaitingEvidence
      })
      return {
        ...output(
          '已按 ' +
            proof.keys.join('、') +
            ' 核对 ' +
            proof.facts.map((f) => (f.field ?? '') + '「' + f.value + '」').join('、') +
            '。请遵照原要求交付一次。',
        ),
        control: { addTools: ['write_document'] },
      }
    },
  })
  const useDocument = defineTool({
    name: 'use_document',
    description:
      '核对并沿用同一任务中已满足要求的现有文本。先完整读取最新版本，quote 填可核对的原文，reason 说明为何无需再写。缺条件、需修改或写回原件时不能用。',
    parameters: obj({
      artifactId: str({ minLength: 1, maxLength: 120 }),
      version: int({ minimum: 1 }),
      quote: str({ minLength: 1, maxLength: 600 }),
      reason: str({ minLength: 1, maxLength: 500 }),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(args, api, ctx) {
      const job = await jobFor(api, ctx)
      const live = acceptedTurn(work, job)
      let note: string | undefined
      work.progress(job, (t) => {
        check(t.revision === live.revision, 'stale', '请按最新要求核对成果。')
        note = adoptDocument(db, t, args)
      })
      check(note, 'stale', '这次工作已经停止。')
      return output(note)
    },
  })
  const assistants = assistantTools(work)
  const tools: ToolRegistration[] = [
    more,
    confirmDelivery,
    useDocument,
    calculationTool(work),
    listComparisonTool(work),
    stateTool(work),
    tableTool(work),
    pageTool(work),
    decisionTool(work),
    methods,
    assistants.find,
    assistants.save,
    remember,
    method,
    read,
    fill,
    folder,
    search,
    summarize,
    analyze,
    edit,
    write,
    canvas,
    photo,
    createVideo,
    replaceClip,
    recall,
    respond,
    schedule,
    once,
    progress,
  ]
  const permission: Permission = (call, job) => {
    if (call.name === 'write_document' || call.name === 'edit_document')
      return checkConcurrentEdit(work, job, call.arguments)
    if (call.name === 'save_assistant') return assistants.permission(call, job)
    if (call.name === 'remember_preference' || call.name === 'save_method') {
      const a = call.arguments
      const task = db.require('tasks', job.taskId)
      const name = db.require('agents', task.agentId).name
      const pref = call.name === 'remember_preference'
      if (!pref)
        return methodProposal(
          db,
          db.require('turns', job.turnId),
          {
            name: String(a.name),
            description: String(a.description),
            instructions: String(a.instructions),
          },
          name,
        )
      let label = ''
      let scopeLabel = ''
      {
        const turn = db.require('turns', job.turnId)
        try {
          const limit = preferenceScope(
            db,
            task,
            {
              turnId: turn.id,
              preference: String(a.preference),
              scope: typeof a.scope === 'string' ? a.scope : undefined,
              rootId: typeof a.rootId === 'string' ? a.rootId : undefined,
              expires: typeof a.expires === 'string' ? a.expires : undefined,
            },
            [turn.text, correctionText(turn)].join('\n'),
            turn.created,
          )
          const scopeText =
            limit.scope === 'project'
              ? 'Only in project “' + db.require('roots', limit.target).name + '”'
              : limit.scope === 'task'
                ? 'This task only'
                : 'All tasks for this assistant'
          scopeLabel =
            scopeText +
            (limit.expires ? ' · Through ' + limit.expires + ' (host time)' : ' · No expiration')
          label =
            limit.label +
            (limit.expires ? ' · 截至 ' + limit.expires + '（含当天，主机时间）' : ' · 长期有效')
        } catch (e) {
          return { block: e instanceof Error ? e.message : '请核对偏好范围。' }
        }
      }
      return {
        kind: 'permission',
        title: '让「' + name + '」记住这条偏好？',
        translations: {
          en: {
            title: 'Let “' + name + '” remember this preference?',
            detail:
              (a.replaces ? 'Replaces · ' + a.replaces + '\n' : '') +
              String(a.preference) +
              '\n' +
              scopeLabel +
              '. Change this in assistant settings.',
          },
        },
        detail:
          (a.replaces ? '替换原偏好 · ' + a.replaces + '\n' : '') +
          String(a.preference) +
          '\n' +
          label +
          '。可在助手设置中更改。',
        options: ['允许一次', '拒绝'],
      }
    }
    if (call.name !== 'plan_recurring' && call.name !== 'plan_once') return
    const a = call.arguments
    const source = sourceAt(job, a.attachment, !!a.watch)
    const turn = db.require('turns', job.turnId)
    let message = a.mode === 'reminder' ? reminderBody(String(a.prompt), turn) : String(a.prompt)
    const example: string[] = []
    const exampleEn: string[] = []
    if (a.watch) {
      if (!a.mode) return { block: '请明确 mode。仅提醒填 reminder，确实要由助手处理才填 work。' }
      if (!source)
        return {
          block: '按对象监控需指定唯一的工作目录样本。已有附件请核对 attachment 序号，否则请用户补充。',
        }
      if (
        a.mode === 'reminder' &&
        /(?:读取|打开|查看|检查|分析).{0,8}(?:附件|文件|表格)|不要提醒|不提醒|不通知/u.test(message)
      )
        return {
          block:
            '请将筛选条件全部放在 watch 中。prompt 直接写给用户的通知正文，不写如何读表或是否提醒，系统会附上命中编号。',
        }
      try {
        const { rule, quote } = proposedWatch(a.watch, turn)
        if (a.mode === 'reminder') message = reminderBody(String(a.prompt), turn, rule)
        const result = previewWatch(source.path, readResource(db, source), rule)
        exampleEn.push(englishWatch.watchLabel(rule))
        if (quote) exampleEn.push('Additional condition · “' + quote + '”')
        exampleEn.push(
          englishWatch.watchSummary(result),
          ...result.examples.map(englishWatch.exampleLabel),
        )
        example.push(watchLabel(rule))
        if (quote) example.push('额外触发依据 · “' + quote + '”')
        example.push(watchSummary(result), ...result.examples.map(exampleLabel))
      } catch (err) {
        return { block: err instanceof Error ? err.message : '无法核对样本。' }
      }
    }
    const origin = db.require('plans', job.turnId).channel
    const route = origin && db.get('channelRoutes', origin.id)
    const details = [
      origin
        ? '投递到 ' +
          (route?.label ?? '已解除的渠道') +
          (route && work.channel?.files(route) ? '（含本次成果文件）' : '（仅发文字）')
        : '',
      a.run_at ? String(a.run_at) : `${a.cron} · ${a.timezone}`,
      source
        ? `每次读取 ${db.require('roots', source.rootId).name} / ${source.path}${a.onlyChanges === 'yes' ? '（仅变化时执行）' : ''}`
        : '',
      ...example,
      a.mode === 'reminder' ? '本机提醒，无需调用模型。' : '',
      a.mode === 'reminder' && a.watch
        ? '通知正文　' + message + '（自动附上编号和触发原因）'
        : message,
    ]
    return {
      kind: 'permission',
      title: (a.run_at ? '创建一次性计划' : '创建周期工作') + '「' + String(a.name) + '」？',
      detail: details.filter(Boolean).join('\n'),
      translations: {
        en: {
          title:
            (a.run_at ? 'Create one-time schedule' : 'Create recurring work') +
            ' “' +
            String(a.name) +
            '”?',
          detail: [
            origin
              ? 'Send to ' +
                (route?.label ?? 'Disconnected channel') +
                (route && work.channel?.files(route) ? ' (including output files)' : ' (text only)')
              : '',
            a.run_at ? String(a.run_at) : a.cron + ' · ' + a.timezone,
            source
              ? 'Read ' +
                db.require('roots', source.rootId).name +
                ' / ' +
                source.path +
                ' each time' +
                (a.onlyChanges === 'yes' ? ' (run only on changes)' : '')
              : '',
            ...exampleEn,
            a.mode === 'reminder' ? 'Local reminder. No model needed.' : '',
            a.mode === 'reminder' && a.watch
              ? 'Notification: ' + message + ' (IDs and trigger reasons will be added)'
              : message,
          ]
            .filter(Boolean)
            .join('\n'),
        },
      },
      options: ['允许一次', '拒绝'],
    }
  }
  return {
    tools,
    permission,
    input: (t) =>
      inputParts(work, t, (facts) => {
        const job = { turnId: t.id, taskId: t.taskId, attempt: t.attempt }
        const current = work.current(job)
        if (
          !current ||
          current.revision !== t.revision ||
          current.correction ||
          ((current.sample || !facts.sample) && (current.inlineText || !facts.inlineText))
        )
          return
        work.progress(job, (turn) => {
          Object.assign(turn, facts)
        })
      }),
    instructions: (job: Job) => {
      const task = db.require('tasks', job.taskId)
      const current = db.require('turns', job.turnId)
      if (current.reversal)
        return '本次撤销指向已知写回记录。只需说明预期变化与确认状态，无需再打开同名工作台改稿。'
      const goalAttempt = current.goal
      const target = deliveryTarget(current)
      const expected = target ? deliverables[target] : undefined
      const delivery = expected
        ? '本次交付要求为' +
          expected.label +
          '。' +
          expected.hint +
          '仅返回文字说明无法完成本次交付。用户后续如更改或取消文件要求，以最新选择为准。'
        : ''
      const goals =
        task.goal && task.goal.state === 'active' && goalAttempt?.id === task.goal.id
          ? `用户目标：${task.goal.text}\n验收条件：${task.goal.target}。本次是第 ${task.goal.attempts}/${task.goal.limit} 次尝试。交代依据，最终验收交给用户。完成当前步骤后调用 report_progress 一次再简要总结。只在取得新进展且还有明确下一步时才返回 more。`
          : ''
      const roots = task.roots.map((id, i) => `目录 ${i + 1} ${db.require('roots', id).name}`)
      if (roots.length)
        roots.push(
          (roots.length === 1
            ? '单目录用 read_material，source 传相对路径，不加目录名或编号。'
            : '多目录用 workspace_files 的 root 和 file，传目录内相对路径。') + '不同文件可同批读。',
        )
      let noteBudget = 4600
      const artifacts = db
        .list('artifacts', 'AND parent=? ORDER BY touched DESC LIMIT 10', task.id)
        .map((a) => {
          const notes = noteSummary(a, Math.min(noteBudget, 3000))
          noteBudget -= notes.length
          const info = currentArtifact(a, notes)
          return pointedPage(a, current)
            ? info +
                '\n可直接用 try_page 试用这一版。用户要求复现时先试原版，把连续操作放进一次试用，改稿前再用 read_material 读取。'
            : info
        })
      if (artifacts.length)
        artifacts.unshift(
          '本任务已有成果。先 read_material 传 source=artifactId 或原样文件名。修改成果用 artifactId 和已读 version，不传目录原件的 target。',
        )
      const created = db.require('turns', job.turnId).created
      const clock =
        '本轮开始时间 ' +
        new Date(created).toISOString() +
        '，主机时区 ' +
        Intl.DateTimeFormat().resolvedOptions().timeZone +
        '。'
      const numeric = likelyNumbers(current)
        ? '涉及数量、单价、时段或限额时，用 calculate 按原始单位验算后再给候选或交付。多条限制需同时满足。可用 file 和 at 逐项检查关键数值。'
        : ''
      return [clock, goals, delivery, numeric, ...roots, ...artifacts].filter(Boolean).join('\n')
    },
  }
}
