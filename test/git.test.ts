import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { Store } from '../src/host/store.ts'
import { changes, review, capturePatch } from '../src/host/files/git.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { repository } from './fixtures/repository.ts'
import { temp } from './helpers.ts'

test('review is scoped, literal, checks stale snapshots and does not change index, HEAD or worktree', async (t) => {
  const dir = temp(t)
  const { folder, name, git, write } = repository(dir)
  const head = git('rev-parse', 'HEAD')
  const index = readFileSync(join(dir, '.git/index'))
  const db = new Store(temp(t))
  t.after(() => db.close())
  const { id } = connectRoot(db, folder)
  const result = await changes(db, id)
  assert.equal(result.branch, 'work')
  assert.equal(result.head, head)
  assert.equal(result.files.length, 4, JSON.stringify(result))
  assert.equal(result.omitted, 1)
  const staged = await review(db, id, name, 'index')
  assert.match(staged.text, /-报价 42\n\+暂存 57/)
  assert.doesNotMatch(staged.text, /当前 63|不要混入|目录以外/)
  assert.equal(staged.added, 1)
  assert.equal(staged.deleted, 1)
  const now = await review(db, id, name, 'working')
  assert.match(now.text, /-暂存 57\n\+当前 63/)
  assert.doesNotMatch(now.text, /报价 42|不要混入|目录以外/)
  await assert.rejects(review(db, id, '../' + name, 'new'), /改动列表/)
  await assert.rejects(review(db, id, '.private', 'new'), /改动列表/)
  const note = await review(db, id, '新建.txt', 'new')
  assert.match(note.text, /\+备注一\n\+备注二\n\\ No newline/)
  assert.equal(note.added, 2)
  const ref = await capturePatch(db, id, name, 'working', now.hash)
  assert.match(readResource(db, ref).toString(), /月 报 · work · \w+ · 未暂存/)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.deepEqual(index, readFileSync(join(dir, '.git/index')))
  assert.equal(readFileSync(join(folder, name), 'utf8'), '当前 63\n')
  write('当前 61')
  await assert.rejects(capturePatch(db, id, name, 'working', now.hash), /已变化/)
  assert.match(readResource(db, ref).toString(), /当前 63/)
  assert.equal((await capturePatch(db, id, name, 'index', staged.hash)).name.startsWith('已暂存'), true)
  writeFileSync(join(folder, '图片.bin'), Buffer.from([0, 1, 2]))
  await assert.rejects(review(db, id, '图片.bin', 'new'), /二进制/)
  rmSync(join(folder, name))
  assert.match((await review(db, id, name, 'working')).text, /-暂存 57/)
  git('config', 'filter.tripwire.clean', 'echo invoked > SHOULD_NOT_EXIST')
  writeFileSync(join(dir, '.gitattributes'), '* filter=tripwire\n')
  await assert.rejects(changes(db, id), /自定义文件/)
  assert.equal(existsSync(join(dir, 'SHOULD_NOT_EXIST')), false)
})
