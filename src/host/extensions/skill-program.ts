import { defineTool } from '@earendil-works/pi-durable'
import { arr, obj, opt, str } from '@earendil-works/pi-schema'
import { z } from 'zod'
import { programRuntime, programPath } from '../../protocol/skill-files.ts'
import { correctionText } from '../../protocol/revisions.ts'
import { openedFiles } from '../files/inputs.ts'
import { fileReferences, mentions } from '../files/mentions.ts'
import type { Request, Resource } from '../../protocol/views.ts'
import type { SkillRef } from '../../protocol/extensions.ts'
import { questionId, jobFor } from '../runtime/bindings.ts'
import { type Permission, output } from '../runtime/hooks.ts'
import { check, WorkError } from '../errors.ts'
import { acceptedTurn, taskFile } from '../files/actions.ts'
import { readResource, validName, scoped } from '../files/resources.ts'
import { deliver } from '../files/artifacts.ts'
import type { Job, Work } from '../work.ts'
import { digest, stable } from '../store.ts'
import { externalEffect, checkPending } from './effects.ts'
import type { extensionCatalog } from './catalog.ts'
import { runProgram } from './skill-runner.ts'

const args = z.strictObject({
  path: z.string().min(1).max(200),
  args: z.array(z.string().max(800)).max(24).default([]),
  inputs: z.array(z.string().min(1).max(240)).max(8).default([]),
  outputs: z.array(z.string().min(1).max(240)).max(4).default([]),
})
function byName(inputs: Resource[], name: string) {
  const files = inputs.filter((f) => f.name === name || f.id === name || f.path === name)
  check(
    files.length === 1,
    'missing_input',
    '无法唯一确定输入文件 ' +
      name +
      '。请用 read_material 打开正确路径，inputs 可填已读相对路径或材料 ID。',
  )
  return files[0]!
}
function names(list: string[]) {
  check(
    list.every((n) => validName(n) === n && !n.startsWith('.') && !/[<>:"|?*]/.test(n)) &&
      new Set(list.map((n) => n.toLowerCase())).size === list.length,
    'bad_filename',
    '请使用不重复的文件名，不要包含目录。',
  )
}

export function skillPrograms(work: Work, catalog: ReturnType<typeof extensionCatalog>) {
  const db = work.db
  function enabled(job: Job) {
    const skill = db.require('turns', job.turnId).skill
    if (!skill || job.reviewer) return false
    const plan = db.require('plans', job.turnId)
    return !plan.reader && plan.authorized && catalog.skill(skill).dependencies.runnable.length > 0
  }
  function prepare(job: Job, value: unknown) {
    const t = acceptedTurn(work, job)
    const skill = t.skill
    check(skill && enabled(job), 'no_skill', '请先在主机明确选择可运行的技能。')
    const parsed = args.safeParse(value)
    check(parsed.success, 'bad_args', '请核对程序入口、参数和输入输出文件。')
    const call = parsed.data
    const entry = catalog.skill(skill)
    const path = call.path
    const engine = programRuntime(path)
    check(
      engine && entry.dependencies.runnable.includes(path),
      'no_program',
      '仅能运行技能清单里的程序。',
    )
    check(
      !call.args.some((v) => /[\0\r\n]|(?:^|=)(?:\/|[A-Za-z]:|~)|\\|(?:^|[=/])\.\.(?:\/|$)/.test(v)),
      'bad_args',
      '请传递相对文件名和单行参数。',
    )
    names(call.outputs)
    const all = openedFiles(db, t)
    const text = t.text + '\n' + correctionText(t)
    // A skill can expose several entry points. A receipt from a helper
    // must not stand in for the program the person named for this result.
    if (t.expected?.some((f) => f.program && call.outputs.includes(f.name))) {
      const named = [correctionText(t), t.text]
        .map((request) => entry.dependencies.runnable.filter((p) => mentions(request, p)))
        .find((paths) => paths.length)
      if (named?.length === 1)
        check(
          path === named[0],
          'wrong_program',
          '请用用户指定的 ' + named[0] + ' 产生交付文件，其他入口只能生成辅助结果。',
        )
    }
    const auto: Resource[] = []
    const inputs = call.inputs.map((n) => {
      if (all.some((f) => [f.path, f.name, f.id].includes(n))) return byName(all, n)
      // Only auto-capture a unique, literal user-named file. A skill document
      // or an argument invented by the model cannot widen the available set.
      const paths = new Set(
        fileReferences(text)
          .map((f) => f.path)
          .filter((p) => p === n || p.endsWith('/' + n)),
      )
      if (mentions(text, n)) paths.add(n)
      const locations = db.require('tasks', job.taskId).roots.flatMap((rootId) =>
        [...paths].flatMap((path) => {
          try {
            scoped(db.require('roots', rootId), path)
            return [{ rootId, path }]
          } catch {
            return []
          }
        }),
      )
      if (locations.length !== 1) return byName(all, n)
      const file = taskFile(work, job, locations[0]!.rootId, locations[0]!.path)
      auto.push(file)
      return file
    })
    call.inputs = inputs.map((f) => f.name)
    names(call.inputs)
    if (auto.length)
      work.progress(job, (row) => {
        row.mounted = [...new Map([...(row.mounted ?? []), ...auto].map((r) => [r.id, r])).values()]
      })
    check(
      inputs.reduce((n, f) => n + f.size, 0) <= 30_000_000,
      'large_inputs',
      '程序输入合计最多 30 MB。',
    )
    const documents = catalog.programFiles(skill)
    const name = 'skill/' + skill.id + '/' + path
    const parameters = {
      ...call,
      id: entry.id,
      version: entry.version,
      resources: inputs.map((r) => [r.id, r.hash]),
    }
    const program: NonNullable<Request['program']> = {
      id: entry.id,
      version: entry.version,
      path,
      signature: digest(stable(parameters)),
      inputs: inputs.map((r) => r.id),
      outputs: call.outputs,
      files: entry.documents.filter((f) => programPath(f.path)).map((f) => f.path),
    }
    const detail = [
      entry.name + ' · ' + entry.version,
      engine === 'node' ? 'Node.js · 临时目录' : 'Python 3 · 临时目录',
      '参数 ' + JSON.stringify(call.args),
      '输入 ' +
        (inputs.map((r) => (r.path ?? r.name) + ' · ' + r.hash.slice(0, 10)).join('、') || '无'),
      '取回 ' + (call.outputs.join('、') || '程序文字输出'),
      '本机程序可能访问其他资源。只允许你信任的代码运行。',
    ].join('\n')
    const english = {
      title: 'Allow ' + program.path + ' to run on the host?',
      detail: [
        entry.name + ' · ' + entry.version,
        (engine === 'node' ? 'Node.js' : 'Python 3') + ' · Temporary directory',
        'Arguments: ' + JSON.stringify(call.args),
        'Inputs: ' +
          (inputs.map((r) => (r.path ?? r.name) + ' · ' + r.hash.slice(0, 10)).join(', ') || 'None'),
        'Return: ' + (call.outputs.join(', ') || 'Program text output'),
        'Local programs may access other resources. Only run code you trust.',
      ].join('\n'),
    }
    return { program, detail, english, call, engine, inputs, documents, name, t, parameters }
  }
  const permission: Permission = (call, job) => {
    if (call.name !== 'run_skill') return
    try {
      const { name, program, detail, english } = prepare(job, call.arguments)
      checkPending(work, job, name)
      return {
        kind: 'permission',
        title: '允许在主机运行 ' + program.path + '？',
        translations: { en: english },
        detail,
        program,
        options: ['允许一次', '拒绝'],
      }
    } catch (e) {
      return { block: e instanceof WorkError ? e.message : '请先检查技能目录和程序内容。' }
    }
  }
  const tool = defineTool({
    name: 'run_skill',
    description:
      '运行用户明确选择的技能中的一个程序。path 必须是列出的程序入口。inputs 填附件、已读或用户点名的文件名，同名可用相对路径或材料 ID。outputs 填要取回的文件名，不带目录。args 按顺序传字符串参数，输入路径写 inputs/文件名，生成的文件必须写 out/文件名。无需写解释器名。需经主机逐次允许。',
    parameters: obj({
      path: str({ maxLength: 200 }),
      args: opt(arr(str({ maxLength: 800 }), { maxItems: 24 })),
      inputs: opt(arr(str({ maxLength: 240 }), { maxItems: 8 })),
      outputs: opt(arr(str({ maxLength: 240 }), { maxItems: 4 })),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute(value, api, ctx) {
      const job = await jobFor(api, ctx)
      const { program, detail, call, engine, inputs, documents, name, t, parameters } = prepare(
        job,
        value,
      )
      const q = t.requests.find((q) => q.id === questionId(job, api.taskId))
      check(
        q?.kind === 'permission' &&
          q.revision === t.revision &&
          q.answer === '允许一次' &&
          q.program?.signature === program.signature &&
          q.detail === detail,
        'changed_program',
        '程序、输入或参数已变更，请重新确认。',
      )
      const files = inputs.map((r) => ({ name: r.name, bytes: readResource(db, r) }))
      const result = await externalEffect(
        work,
        job,
        name,
        parameters,
        async () => {
          const { text, outputs } = await runProgram(
            { ...call, engine, inputs: files, documents },
            ctx.abortSignal ?? new AbortController().signal,
          )
          const delivered = outputs.map((o) =>
            deliver(work, job, t.revision, {
              ...o,
              programSignature: program.signature,
              approvedInputs: inputs,
            }),
          )
          return JSON.stringify({
            program: program.path,
            stdout: text,
            files: delivered.map((d) => ({ name: d.name, id: d.id, version: d.version })),
          })
        },
        { programSignature: program.signature },
      )
      return output(result)
    },
  })
  function source(ref: SkillRef & { path: string }) {
    check(programPath(ref.path), 'no_program', '请选择已导入的程序文件。')
    return catalog.document(ref, ref.path)
  }
  return { enabled, permission, source, tool }
}
