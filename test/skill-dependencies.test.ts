import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, symlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadSkills, parseSkill } from '../src/host/extensions/skills.ts'
import { saveSkill, pinnedDocument } from '../src/host/extensions/skill-documents.ts'
import { temp } from './helpers.ts'
import { agent } from './fixtures/agent.ts'
import { extensionAction } from '../src/protocol/extensions.ts'

const guide =
  '使用 [轮值配置](轮值配置.md)；缺校旗时查看 [补充规则](notes/standby.md)。执行 `node scripts/calc.mjs`，输出 out/时长.md。'
const nested = '读 [校时表](notes/time%20table.csv)，遇到停电时用 `scripts/fallback.py`。'
const files = [
  { path: '轮值配置.md', text: nested },
  { path: 'notes/time table.csv', text: '班次,时长\nB4,287\n' },
  { path: 'scripts/calc.mjs', text: "import './lib/hours.mjs'" },
  { path: 'scripts/lib/hours.mjs', text: 'export default 1' },
  { path: 'scripts/checks/rule.xsd', text: '<schema/>' },
]
test('a portable manifest follows root guides and nested references, reports missing dependencies and includes only named runnable entries', async (t) => {
  const folder = temp(t),
    dir = join(folder, 'shifts')
  mkdirSync(dir)
  const md = '---\nname: 轮值员\ndescription: ' + '班'.repeat(1190) + '\n---\n' + guide
  writeFileSync(join(dir, 'SKILL.md'), md)
  for (const file of files) {
    const path = join(dir, file.path)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, file.text)
  }
  writeFileSync(join(dir, 'never-read.md'), 'private note')
  writeFileSync(join(dir, 'scripts', 'unrelated.txt'), 'unrelated')
  writeFileSync(join(dir, 'play.mjs'), 'console.log(123)')
  const outside = temp(t)
  writeFileSync(join(outside, 'hidden.md'), 'private')
  symlinkSync(outside, join(dir, 'external'), 'junction')
  const loaded = loadSkills(folder)
  assert.deepEqual(loaded.failed, [])
  const skill = loaded.skills[0]!
  assert.equal(parseSkill(md, 'shifts').description.length, 1190)
  assert.deepEqual(skill.documents.map((d) => d.path).sort(), files.map((d) => d.path).sort())
  assert.deepEqual(skill.dependencies.missing.sort(), ['notes/standby.md', 'scripts/fallback.py'])
  assert.deepEqual(skill.dependencies.programs, ['scripts/calc.mjs'])
  assert.deepEqual(skill.dependencies.runnable, ['scripts/calc.mjs'])
  const next = temp(t)
  const docs = skill.documents.map((d) => ({
    path: d.path,
    text: pinnedDocument(folder, skill.id, skill.documents, d.path),
  }))
  saveSkill(next, 'shifts', md, docs)
  assert.equal(loadSkills(next).skills[0]!.version, skill.version)
  writeFileSync(join(next, 'shifts', 'scripts', 'lib', 'hours.mjs'), 'export default 2')
  assert.notEqual(loadSkills(next).skills[0]!.version, skill.version)
  assert.throws(() => pinnedDocument(next, 'shifts', skill.documents, 'scripts/lib/hours.mjs'), /更改/)
  assert.throws(
    () => saveSkill(next, 'unlisted', guide, [{ path: 'personal.md', text: 'hidden' }]),
    /引用/,
  )
  assert.throws(() =>
    saveSkill(next, 'secret', '参见 [x](.secrets/prod.txt)', [
      { path: '.secrets/prod.txt', text: 'oops' },
    ]),
  )
  assert.equal(existsSync(join(next, 'unlisted')), false)
})
test('a broken package can still be used for its available steps, missing files are visible before the first model request', async (t) => {
  const a = await agent(t, () => ({ text: '已告知缺失说明。' }))
  const action = extensionAction.parse({
    kind: 'skill',
    id: 'shifts',
    markdown: guide,
    documents: files,
    revision: a.runtime.extensionView.revision,
  })
  const view = await a.runtime.manageExtensions(action)
  const entry = view.entries.find((e) => e.id === 'shifts')!
  assert.deepEqual(entry.dependencies?.missing.sort(), ['notes/standby.md', 'scripts/fallback.py'])
  assert.equal(entry.documentCount, 2)
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    skill: { id: entry.id, version: entry.version! },
    text: '确认可执行的步骤。',
  }).taskId!
  await a.result(id)
  const outer = JSON.stringify(a.calls[0]?.messages)
  assert.match(outer, /未导入|缺少/)
  assert.match(outer, /scripts\/fallback\.py/)
  assert.match(outer, /轮值配置\.md/)
  assert.doesNotMatch(outer, /export default 1|B4,287/)
})
test('a loop cannot smuggle hidden or unrelated files through the package selection', async () => {
  const { skillSelection } = await import('../src/protocol/skill-files.ts')
  const rows = [
    { path: 'folder/first.md', text: '[第二份](sub/next.md)' },
    { path: 'folder/sub/next.md', text: '[第一份](../first.md)\n[跨界](../../../sensitive.md)' },
    { path: 'sensitive.md', text: 'not a dependency' },
    { path: 'extra.md', text: 'never referenced' },
    { path: 'scripts/surprise.js', text: 'x' },
  ]
  const manifest = skillSelection(
    '[开始](folder/first.md) [外站](https://example.test/extra.md) [不送](.credentials/extra.md)',
    rows,
  )
  assert.deepEqual(manifest.paths.sort(), ['folder/first.md', 'folder/sub/next.md'])
  assert.equal(manifest.problems.length, 2)
})

test('a selected skill resolves a linked guide by path alone, but cannot read executable assets or a different version', async (t) => {
  const a = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'read_skill', args: { path: 'atlas.md', query: '枫港' } }
    if (i === 1) return { tool: 'read_skill', args: { path: 'scripts/scan.py' } }
    if (i === 2) return { tool: 'read_skill', args: { path: 'atlas.md', version: 'old' } }
    if (i === 3) return { tool: 'read_skill', args: { path: 'atlas.md', id: 'other' } }
    return { text: '枫港用蓝牌。' }
  })
  const view = await a.runtime.manageExtensions({
    kind: 'skill',
    revision: a.runtime.extensionView.revision,
    id: 'buoys',
    markdown:
      '---\nname: 水印\ndescription: 读取航道说明\n---\n[说明](atlas.md) [维护](scripts/scan.py)',
    documents: [
      {
        path: 'atlas.md',
        text:
          '仅摘要中不应出现。\n' + '浮标用白底\n'.repeat(3100) + '港口细则\n枫港用蓝牌\n落水时请回收。',
      },
      { path: 'scripts/scan.py', text: 'print("program not a guide")' },
    ],
  })
  const selected = view.entries.find((e) => e.id === 'buoys')!
  const task = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请查指南，枫港用什么牌？',
    skill: { id: selected.id, version: selected.version! },
  }).taskId!
  const turn = await a.result(task)
  assert.deepEqual(
    turn.steps.map((s) => s.status),
    ['done', 'error', 'error', 'error'],
  )
  assert.match(turn.steps[0]!.summary, /枫港用蓝牌/)
  assert.doesNotMatch(turn.steps[0]!.summary, /仅摘要/)
  assert.doesNotMatch(JSON.stringify(a.calls), /program not a guide/)
})
