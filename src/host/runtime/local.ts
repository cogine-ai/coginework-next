import { hitLabel as englishHit } from '../../protocol/tables-english.ts'
import { localGuide } from '../../protocol/builtins.ts'
import { hitLabel } from '../../protocol/watch.ts'
import { makePoster, openPoster } from '../files/posters.ts'
import { createCut } from '../files/cuts.ts'
import { localInput, shortcutOf } from '../../protocol/shortcuts.ts'
import { check } from '../errors.ts'
import { type Job, type Work, type Completion } from '../work.ts'
import { readExcerpt } from '../files/excerpts.ts'
import { makeAnalysis, makeReport, writeDocument } from '../files/actions.ts'

/** These shortcuts perform deterministic work and never pretend to be a language model. */
export async function localRun(
  work: Work,
  job: Job,
  signal: AbortSignal,
): Promise<Completion | undefined> {
  const turn = work.current(job)
  if (!turn) return
  if (turn.status === 'stopping') {
    return { status: 'stopped', reply: '' }
  }
  const { method } = work.db.require('plans', turn.id)
  check(!turn.skill, 'needs_model', '此技能需要使用模型。请选择模型后重试。')
  if (method?.recipe) {
    const reply = await makeAnalysis(work, job, '1', method.recipe)
    return { status: 'done', reply }
  }
  check(!method || method.shortcut, 'needs_model', '此方法需要使用模型。请选择模型后重试。')
  check(
    !method || !shortcutOf(turn.text) || shortcutOf(turn.text) === method.shortcut,
    'wrong_shortcut',
    '指令与方法不匹配，请检查后重试。',
  )
  const text = localInput(turn.text, method)
  const [first = '', ...lines] = text.split(/\r?\n/)
  const [cmd = '', ...params] = first.split(/\s+/)
  const arg = params.join(' ')
  const files = turn.files.map((id) => work.db.require('resources', id))
  let reply: string
  if (turn.analysis) reply = await makeAnalysis(work, job, '1', turn.analysis)
  else if (
    cmd === '/表格' ||
    cmd === '/report' ||
    (!text && files.length === 1 && /\.(csv|tsv|xlsx)$/i.test(files[0]!.name))
  ) {
    check(files.length === 1, 'select_source', '请添加一份 CSV、TSV 或 XLSX 表格')
    reply = await makeReport(work, job, '1', arg)
  } else if (
    cmd === '/剪辑' ||
    cmd === '/cut' ||
    (!text && files.length === 1 && /\.cwcut\.zip$/i.test(files[0]!.name))
  ) {
    check(files.length, 'missing_file', '请选择视频、图片或 .cwcut.zip 工程包')
    reply = createCut(work, job, files, arg, lines).message
  } else if (cmd === '/导出短片') {
    check(files.length === 1, 'missing_project', '请选定一个短片工程')
    reply = await (await import('../files/render.ts')).exportCut(work, job, files[0]!.id, signal)
  } else if (
    (!text || cmd === '/海报' || cmd === '/poster') &&
    files.length === 1 &&
    /\.cw\.(?:json|zip)$/i.test(files[0]!.name)
  ) {
    reply = openPoster(work, job, files[0]!)
  } else if (cmd === '/海报' || cmd === '/poster') {
    check(arg, 'empty', '请在 /海报 后输入标题')
    reply = makePoster(work, job, arg, lines.join(' '), files)
  } else if (cmd === '/笔记' || cmd === '/note') {
    const title = arg || (cmd === '/note' ? 'Note' : '笔记')
    check(arg || lines.length, 'empty', '请写下笔记标题和内容')
    reply = await writeDocument(
      work,
      job,
      /\.(docx|pptx)$/i.test(arg) ? arg : title.slice(0, 42) + '.md',
      '# ' + title.replace(/\.(docx|pptx)$/i, '') + '\n\n' + lines.join('\n'),
    )
  } else if (cmd === '/阅读' || cmd === '/read' || (!text && files.length)) {
    check(files.length, 'empty', '请先添加要阅读的文件')
    const texts = []
    const steps: import('../../protocol/views.ts').Step[] = []
    for (const ref of files.slice(0, 5)) {
      const result = await readExcerpt(work, ref, {
        human: cmd === '/read' ? 'en' : 'zh-CN',
        query: first.slice(cmd.length).trim() || undefined,
      })
      texts.push(result.text)
      if (result.reading)
        steps.push({
          id: 'local-' + texts.length,
          name: 'read_material',
          status: 'done',
          summary: ref.name,
          reading: result.reading,
        })
    }
    if (files.length > 5)
      texts.push(
        cmd === '/read'
          ? 'Only the first five attachments were read. Send the rest in another batch.'
          : '本次只读取了前 5 份附件，其余请分批阅读。',
      )
    return { status: 'done', reply: texts.join('\n\n---\n\n'), steps }
  } else if (cmd === '/提醒' || cmd === '/remind') {
    check(arg, 'empty', '请填写提醒内容')
    reply =
      (cmd === '/remind' ? '**Reminder**\n\n' : '**提醒**\n\n') +
      [
        arg,
        ...lines,
        ...(turn.schedule?.hit
          ? ['', (cmd === '/remind' ? englishHit : hitLabel)(turn.schedule.hit)]
          : []),
      ].join('\n')
  } else reply = localGuide
  return { status: 'done', reply }
}
