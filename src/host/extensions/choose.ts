import { check } from '../errors.ts'
import { fileReferences, mentions } from '../files/mentions.ts'
import { turnFiles } from '../../protocol/revisions.ts'
import type { Turn, Request } from '../../protocol/views.ts'
import type { Work } from '../work.ts'
import { key } from '../store.ts'

// A direct request for one installed program can be resolved before
// admission. Choosing a skill never approves the execution of its code.
export function offerSkill(work: Work, t: Turn): Request | undefined {
  if (t.refreshOf || t.model === 'workbench' || t.method || t.skill || t.reviewScope || t.attempt !== 1)
    return
  const plan = work.db.require('plans', t.id)
  if (!plan.authorized || plan.reader || plan.windowId) return
  if (
    !/运行|执行|调用|用.{0,24}技能|\b(?:run|execute|invoke|use)\b/i.test(t.text) ||
    /(?:不(?:要|用|必)|禁止|无需|不要实际).{0,5}(运行|执行|调用)|\b(?:do not|don't|never)\s+(?:run|execute|use)\b/iu.test(
      t.text,
    )
  )
    return
  const candidates = [...work.skills].filter(
    ([id, s]) =>
      s.programs?.length &&
      (mentions(t.text, id) || mentions(t.text, s.name) || s.programs.some((p) => mentions(t.text, p))),
  )
  if (candidates.length !== 1) return
  const [id, { name, version, programs }] = candidates[0]!
  const files = new Set(turnFiles(t).map((id) => work.db.require('resources', id).name))
  for (const { path } of fileReferences(t.text)) if (!programs?.includes(path)) files.add(path)
  return {
    id: key(),
    kind: 'permission',
    selection: { id, name, version },
    revision: t.revision,
    title: '使用「' + name + '」继续？',
    translations: {
      en: {
        title: 'Continue with “' + name + '”?',
        detail: [
          name + ' · ' + version,
          files.size ? 'Files: ' + [...files].join(', ') : '',
          'This selects the skill. You’ll review the program, input versions and arguments before it runs.',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    },
    detail: [
      name + ' · ' + version,
      files.size ? '涉及文件 ' + [...files].join('、') : '',
      '这里只选择技能。执行前会单独展示程序、输入版本和参数，等你确认。',
    ]
      .filter(Boolean)
      .join('\n'),
    options: ['选择并继续', '取消运行'],
  }
}
export function chooseSkill(work: Work, t: Turn, q: Request, answer: string) {
  if (!q.selection || answer !== '选择并继续') return
  const skill = work.skills.get(q.selection.id)
  check(
    skill?.version === q.selection.version && skill.programs?.length,
    'changed_skill',
    '技能已变更或停用，请取消后重新选择。',
  )
  t.skill = q.selection
  for (const output of t.expected ?? []) output.program = true
}
