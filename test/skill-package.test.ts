import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { saveSkill, pinnedDocument } from '../src/host/extensions/skill-documents.ts'
import { loadSkills } from '../src/host/extensions/skills.ts'
import { parseSkill } from '../src/host/extensions/skills.ts'
import { temp } from './helpers.ts'

test('a reference-only change invalidates the selected skill, including before a reload', (t) => {
  const folder = temp(t)
  const file = { path: 'references/会计/退款.md', text: '以到账月份为准' }
  saveSkill(folder, 'check', '检查退款', [file])
  const one = loadSkills(folder).skills[0]!
  assert.deepEqual(
    one.documents.map((d) => d.path),
    [file.path],
  )
  assert.equal(pinnedDocument(folder, one.id, one.documents, file.path), file.text)
  assert.throws(() => pinnedDocument(folder, one.id, one.documents, 'SKILL.md'), /未找到/)
  writeFileSync(join(folder, one.id, file.path), '以发起月份为准')
  assert.throws(() => pinnedDocument(folder, one.id, one.documents, file.path), /已更改/)
  const two = loadSkills(folder).skills[0]!
  assert.notEqual(two.version, one.version)
  assert.equal(pinnedDocument(folder, one.id, two.documents, file.path), '以发起月份为准')
  assert.throws(() => saveSkill(folder, 'check', '替换', []), /已存在/)
})

test('only listed text can be packaged, ambiguous paths and partial installs are rejected', (t) => {
  const folder = temp(t)
  for (const paths of [
    ['references/../../secret.txt'],
    ['scripts/run.sh'],
    ['assets/con.txt'],
    ['assets/Logo.md', 'assets/logo.md'],
    ['references/.cache/passwords.txt'],
    ['references/abc.md', 'references/abc.md/nested.md'],
  ]) {
    assert.throws(() =>
      saveSkill(
        folder,
        'failed',
        '示例',
        paths.map((path) => ({ path, text: '说明' })),
      ),
    )
    assert.deepEqual(readdirSync(folder), [])
  }
  saveSkill(folder, 'valid', '检查', [])
  mkdirSync(join(folder, 'valid', 'scripts'))
  writeFileSync(join(folder, 'valid', 'scripts', 'hidden.md'), '不要读取')
  const others = temp(t)
  writeFileSync(join(others, '其他资料.md'), '不可见')
  symlinkSync(others, join(folder, 'valid', 'references'), 'junction')
  const res = loadSkills(folder).skills[0]!
  assert.deepEqual(res.documents, [])
  assert.equal(res.version, parseSkill('检查', 'valid').version)
})
