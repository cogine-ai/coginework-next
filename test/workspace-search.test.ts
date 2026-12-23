import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { connectRoot, scanRoot } from '../src/host/files/resources.ts'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { Store } from '../src/host/store.ts'
import type { Chat } from './fixtures/chat-service.ts'

const lastResult = (r: Chat) => r.messages.findLast((m) => m.role === 'tool')?.content ?? ''
function next(r: Chat) {
  return /"next":"([^"]+)"/.exec(lastResult(r))?.[1]
}
test('a content lookup finds complete identifiers in same-named nested notes with accountable omissions', async (t) => {
  const root = temp(t)
  for (const area of ['仓库', '柜台']) {
    mkdirSync(join(root, area))
    writeFileSync(join(root, area, '签收.txt'), '记录\n本场标记NX-804已收。')
  }
  for (const [name, code] of Object.entries({
    alias: 'NX-8040',
    pre: 'SNX-804',
    suffix: 'NX-804-Y',
    other: 'NX-808',
    '.secret': 'NX-804',
  }))
    writeFileSync(join(root, name), code)
  writeFileSync(join(root, 'bad.bin'), Buffer.from('NX-804\0二进制'))
  if (process.platform !== 'win32') symlinkSync(join(root, '仓库'), join(root, '快捷方式'))
  const app = await agent(t, (_, i) =>
    i === 0
      ? { tool: 'search_workspace', args: { root: '1', query: 'NX-804', match: 'identifier' } }
      : i === 1
        ? { tool: 'read_material', args: { source: '柜台/签收.txt' } }
        : { text: '柜台和仓库均已签收。' },
  )
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '在全部记录中找签收编号 NX-804',
  }).taskId!
  const turn = await app.result(id)
  assert.equal(turn.steps[0]?.status, 'done', turn.steps[0]?.summary)
  const r = JSON.parse(lastResult(app.calls[1]!))
  assert.equal(r.total, 7)
  assert.equal(r.searched, 6)
  assert.equal(r.skipped.binary, 1)
  assert.deepEqual(
    r.matches.map((m: { path: string }) => m.path).sort(),
    ['仓库/签收.txt', '柜台/签收.txt'].sort(),
  )
  assert.equal(r.matches[0].line, 2)
  assert.equal(r.next, undefined)
  assert.equal(
    turn.steps[0]?.lookup?.hits?.find((h) => h.path === '柜台/签收.txt')?.hash,
    turn.steps[1]?.reading?.resource.hash,
  )
  assert.equal(turn.steps[0]?.reading, undefined)
  assert.equal(app.db.list('resources').length, 1)
})
test('the model can reuse literal paths without stripping real filename prefixes, including at dot root', async (t) => {
  const dir = temp(t)
  mkdirSync(join(dir, '文件 资料'))
  writeFileSync(join(dir, '雪.txt'), '白色')
  writeFileSync(join(dir, '文件 雪.txt'), '蓝色')
  writeFileSync(join(dir, '文件 资料', '目录 冬.txt'), '梅树')
  const a = await agent(t, (req, i) => {
    if (i === 0) return { tool: 'workspace_files', args: { root: '1', path: '.' } }
    if (i === 1)
      return {
        tool: 'workspace_files',
        args: { root: '1', path: JSON.parse(lastResult(req)).directories[0] },
      }
    if (i === 2)
      return { tool: 'read_material', args: { source: JSON.parse(lastResult(req)).files[0] } }
    if (i === 3) return { tool: 'search_workspace', args: { root: '1', path: './', query: '蓝色' } }
    return { text: '看完了' }
  })
  const task = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '核对目录里的文件，再找蓝色。',
  })
  const turn = await a.result(task.taskId!)
  const first = JSON.parse(lastResult(a.calls[1]!))
  assert.deepEqual(first.files.sort(), ['文件 雪.txt', '雪.txt'].sort())
  assert.deepEqual(first.directories, ['文件 资料'])
  assert.equal(first.end, 3)
  assert.equal(turn.steps[0]?.lookup?.path, '')
  assert.equal(turn.steps[0]?.lookup?.searched, 3)
  assert.equal(turn.steps[2]?.reading?.resource.path, '文件 资料/目录 冬.txt')
  assert.equal(turn.steps[3]?.lookup?.hits?.[0]?.path, '文件 雪.txt')
})

test('both directory limits carry a continuation and never cut off a long file name', async (t) => {
  const root = temp(t)
  for (let i = 1; i <= 325; i++)
    writeFileSync(join(root, '长档名'.repeat(22) + String(i).padStart(3, '0') + '.md'), '原件 ' + i)
  const app = await agent(t, (r, i) =>
    i === 0 || (i < 8 && next(r))
      ? { tool: 'workspace_files', args: { root: '1', cursor: next(r) } }
      : { text: '查完了。' },
  )
  const r = connectRoot(app.db, root)
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [r.id],
    text: '检查全部文件名，列到最后一份',
  }).taskId!
  const turn = await app.result(id)
  const pages = app.calls.slice(1).map(lastResult)
  assert.ok(pages.length > 1)
  assert.match(pages[0]!, /"total":325/)
  assert.match(pages[0]!, /"next":"/)
  for (const page of pages)
    for (const file of JSON.parse(page).files) assert.match(file, /^(?:长档名){22}\d\d\d\.md$/)
  const files = pages.flatMap((p) => [...p.matchAll(/(?:长档名){22}(\d\d\d)\.md/g)].map((m) => m[1]!))
  assert.equal(files.length, 325)
  assert.equal(new Set(files).size, 325)
  assert.equal(files.at(-1), '325')
  assert.equal(turn.steps.at(-1)?.lookup?.next, undefined)
  const first = scanRoot(app.db, r.id, '')
  assert.equal(first.total, 325)
  const second = scanRoot(app.db, r.id, '', '', first.next)
  assert.equal(second.files.length, 25)
  assert.equal(second.more, false)
  writeFileSync(join(root, '新一份.md'), '新增')
  assert.throws(() => scanRoot(app.db, r.id, '', '', first.next), /变化/)
})
test('body pages keep their query and inventory, can resume past 8 pages and distinguish zero hits', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 241; i++)
    writeFileSync(join(root, String(i).padStart(3, '0') + '.md'), 'G4 结项' + i)
  const app = await agent(t, (r, i) => {
    const cursor = next(r)
    if (!i || (cursor && i < 18))
      return { tool: 'search_workspace', args: { root: '1', query: 'G4', cursor } }
    if (!lastResult(r).includes('none') && i < 18)
      return { tool: 'search_workspace', args: { root: '1', query: 'none' } }
    return { text: '检查完成' }
  })
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '查清所有 G4，再查 none。',
  }).taskId!
  const turn = await app.result(id)
  assert.ok(turn.steps.length >= 11, turn.steps.at(-1)?.summary)
  const pages = turn.steps.map((s) => s.lookup)
  const paths = pages.flatMap((p) => p?.hits?.map((h) => h.path) ?? [])
  assert.equal(paths.length, 241)
  assert.equal(new Set(paths).size, 241)
  assert.equal(pages.at(-1)?.searched, 241)
  assert.equal(pages.at(-1)?.hits?.length, 0)
  assert.equal(turn.synthesis, undefined)
})
test('search cannot access another workspace or silently resume on a changed inventory', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 30; i++) writeFileSync(join(root, '记录' + i + '.md'), '同一主题')
  const db = new Store(temp(t))
  t.after(() => db.close())
  const outside = connectRoot(db, temp(t)).id
  const app = await agent(t, (r, i) => {
    if (i === 1) writeFileSync(join(root, '记录2.md'), '同一主题的补充')
    return i === 3
      ? { text: '检索需要重来' }
      : {
          tool: 'search_workspace',
          args: { root: i === 2 ? outside : '1', query: '同一主题', cursor: next(r) },
        }
  })
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(app.db, root).id],
    text: '查找同一主题',
  }).taskId!
  const turn = await app.result(id)
  assert.equal(turn.steps[0]?.status, 'done')
  assert.equal(turn.steps[1]?.status, 'error')
  assert.match(lastResult(app.calls[2]!), /变化/)
  assert.equal(turn.steps[2]?.status, 'error')
})

test('an early summary cannot silently claim an exhaustive search; one nudge resumes the exact page', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 27; i++) writeFileSync(join(root, '记录' + i + '.md'), '枝条')
  const app = await agent(t, (r, i) => {
    if (i === 0 || i === 2)
      return {
        tool: 'search_workspace',
        args: { root: '1', query: '枝条', cursor: i === 2 ? next(r) : undefined },
      }
    return { text: i === 1 ? '全部有 24 份。' : '已查完 27 份。' }
  })
  const task = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '找出全部包含枝条的文件，统计总数',
    roots: [connectRoot(app.db, root).id],
  }).taskId!
  const turn = await app.result(task)
  assert.equal(turn.reply, '已查完 27 份。')
  assert.equal(turn.steps.length, 2)
  assert.equal(turn.outcome?.state, 'replied')
  assert.match(JSON.stringify(app.calls[2]?.messages), /还没有查到末页/)
})
test('unfinished or unreadable pages are not reported as an exhaustive result if the assistant stops twice', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 33; i++) writeFileSync(join(root, '记录' + i + '.md'), '枝条')
  const app = await agent(t, (_, i) =>
    i ? { text: '全部有 24 份。' } : { tool: 'search_workspace', args: { root: '1', query: '枝条' } },
  )
  const task = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '找出全部包含枝条的文件，统计总数',
    roots: [connectRoot(app.db, root).id],
  }).taskId!
  const turn = await app.result(task)
  assert.equal(app.calls.length, 3)
  assert.equal(turn.outcome?.state, 'partial')
  assert.match(turn.outcome?.remaining[0]?.detail ?? '', /24.*33/)
})

test('a code-shaped identifier defaults to whole tokens, while a requested prefix stays a literal substring', async (t) => {
  const { searchWorkspace } = await import('../src/host/files/workspace-search.ts')
  const db = new Store(temp(t))
  t.after(() => db.close())
  const path = temp(t)
  for (const [id, value] of [
    'A-CZ-981',
    'CZ-9810',
    'CZ-981_X',
    '票号cz-981已签收',
    'CZ-981',
    'cz-981.extra',
  ].entries())
    writeFileSync(join(path, id + '.txt'), value)
  const root = connectRoot(db, path).id
  const search = async (query: string, match?: 'literal' | 'identifier') =>
    (await searchWorkspace(db, root, { query, match })).lookup
  const implicit = await search('CZ-981')
  assert.equal(implicit.match, 'identifier')
  assert.deepEqual(
    implicit.hits?.map((f) => f.path),
    ['3.txt', '4.txt', '5.txt'],
  )
  assert.equal((await search('CZ-981', 'literal')).hits?.length, 6)
  assert.equal((await search('CZ-')).hits?.length, 6)
  assert.equal((await search('票号')).match, 'literal')
  assert.equal((await search('CZ')).match, 'literal')
})
test('a user request for prefix matching can find a longer code even when the tool omits a match mode', async (t) => {
  const root = temp(t)
  writeFileSync(join(root, '甲.txt'), '检定集合 HN-37B')
  const a = await agent(t, (_, i) =>
    !i
      ? { tool: 'search_workspace', args: { root: '1', query: 'HN-37' } }
      : { text: '查到了 HN-37B。' },
  )
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '检索前缀为 HN-37 的编号',
    roots: [connectRoot(a.db, root).id],
  }).taskId!
  const turn = await a.result(id)
  assert.equal(turn.steps[0]?.lookup?.match, 'literal')
  assert.equal(turn.steps[0]?.lookup?.hits?.length, 1)
})

test('a complete content pass supplies the file count without a second directory listing', async (t) => {
  const { searchWorkspace } = await import('../src/host/files/workspace-search.ts')
  const db = new Store(temp(t))
  t.after(() => db.close())
  const dir = temp(t)
  for (let i = 0; i < 14; i++) writeFileSync(join(dir, i + '.txt'), i === 3 ? 'K-142' : 'K-1428')
  const full = await searchWorkspace(db, connectRoot(db, dir).id, { query: 'K-142' })
  const value = JSON.parse(full.text)
  assert.match(value.note, /已检索 14 份/)
  assert.match(value.note, /命中 1 份/)
  assert.match(value.note, /无需.*列/)
})

test('counting the content search and naming its matches does not require an inventory of unrelated files', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 321; i++) writeFileSync(join(root, i + '.txt'), i === 118 ? 'NX-720' : 'NX-7203')
  const report = '仅 118.txt 命中。检索了 321 份。'
  const app = await agent(t, (_, i) =>
    i === 0
      ? { tool: 'search_workspace', args: { root: '1', query: 'NX-720' } }
      : i === 1
        ? { tool: 'workspace_files', args: { root: '1' } }
        : { text: i === 2 ? report : '被要求重新列目录，前面提过的文件省略。' },
  )
  const task = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '检索全部记录中编号为 NX-720 的原件，列出文件名，说明一共检索了多少份文件。',
    roots: [connectRoot(app.db, root).id],
  }).taskId!
  const turn = await app.result(task)
  assert.equal(turn.reply, report)
  assert.equal(turn.outcome?.state, 'replied')
  const preview = JSON.parse(lastResult(app.calls[2]!))
  assert.equal(preview.total, 321)
  assert.ok(preview.files.length <= 8)
  assert.equal(preview.end, preview.files.length)
  assert.ok(preview.next)
  assert.match(preview.note, /概览/)
  assert.equal(scanRoot(app.db, turn.steps[0]!.lookup!.rootId, '', '', preview.next).start, preview.end)
})

test('an explicit complete inventory still requires all its pages even after a content search', async (t) => {
  const root = temp(t)
  for (let i = 0; i < 303; i++) writeFileSync(join(root, i + '.txt'), '抽样')
  const app = await agent(t, (_, i) =>
    i === 0
      ? { tool: 'search_workspace', args: { root: '1', query: '签名' } }
      : i === 1
        ? { tool: 'workspace_files', args: { root: '1' } }
        : { text: '找了 303 个文件，列完了。' },
  )
  const id = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '在全部正文里搜索签名，另外列出所有文件名，并说明一共多少份。',
    roots: [connectRoot(app.db, root).id],
  }).taskId!
  const turn = await app.result(id)
  assert.equal(turn.steps[1]?.lookup?.end, 300)
  assert.equal(turn.outcome?.state, 'partial')
  assert.match(turn.outcome?.remaining[0]?.detail ?? '', /300.*303/)
})

test('an omitted root is unambiguous only with a single linked workspace', async (t) => {
  const a = temp(t),
    b = temp(t)
  writeFileSync(join(a, 'notes.md'), '路径不可猜 A-16')
  writeFileSync(join(b, 'notes.md'), '路径不可猜 B-19')
  const sequence = [
    { tool: 'search_workspace', args: { query: 'A-16' } },
    { tool: 'workspace_files', args: { file: 'notes.md', root: '.' } },
    { text: '可读' },
    { tool: 'search_workspace', args: { query: 'A-16' } },
    { tool: 'workspace_files', args: { file: 'notes.md' } },
    { tool: 'workspace_files', args: { file: 'notes.md', root: '2' } },
    { text: '范围已指定' },
  ]
  const app = await agent(t, (_, i) => sequence[i]!)
  const roots = [connectRoot(app.db, a).id, connectRoot(app.db, b).id]
  function read(ids: string[]) {
    return app.result(
      app.send({ kind: 'task.start', agentId: 'default', text: '读工作目录中的说明。', roots: ids })
        .taskId!,
    )
  }
  const one = await read(roots.slice(0, 1))
  assert.deepEqual(
    one.steps.map((s) => s.status),
    ['done', 'done'],
  )
  assert.match(one.steps.at(-1)!.summary, /A-16/)
  const two = await read(roots)
  assert.deepEqual(
    two.steps.map((s) => s.status),
    ['error', 'error', 'done'],
  )
  assert.match(two.steps[0]!.summary, /目录编号/)
  assert.match(two.steps.at(-1)!.summary, /B-19/)
})
