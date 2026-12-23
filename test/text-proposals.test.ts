import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { publisher } from '../src/host/files/publications.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'

async function scenario(
  t: TestContext,
  name: string,
  source: string,
  text: string,
  actions: { tool: string; args: Record<string, unknown> }[],
) {
  const dir = temp(t)
  mkdirSync(join(dir, 'archive'))
  const path = 'archive/' + name
  const file = join(dir, path)
  writeFileSync(file, source)
  const a = await agent(t, (_, i) => actions[i] ?? { text: '请核对结果。' })
  const taskId = a.send({
    kind: 'task.start',
    text,
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
  }).taskId!
  const result = await a.result(taskId)
  const row = result.originals?.find((o) => o.path === path)
  const app = publisher(a.work)
  t.after(() => app.close())
  const preview = () => a.work.previewOriginal(taskId, result.id, row!.source!.id)
  const apply = async () => {
    const r = a.send({
      kind: 'original.commit',
      taskId,
      turnId: result.id,
      sourceId: row!.source!.id,
      preview: preview().token,
    })
    await app.settle(r.publicationId!)
  }
  return { ...a, file, taskId, result, row, preview, apply }
}
const read = (source: string) => ({ tool: 'read_material', args: { source } })
const edit = (target: string, before: string, after: string) => ({
  tool: 'edit_document',
  args: { target, edits: [{ before, after }] },
})
const samples = [
  ['lanes.json', '{\n  "north": 14,\n  "east": 15\n}', '"east": 15', '"east": 21'],
  ['slips.csv', 'number,title,room\n1,"shoes, blue",box2\n2,coat,box2', '2,coat,box2', '2,coat,box9'],
  ['labels.tsv', 'label\tqty\n蓝\t2\n绿\t7', '蓝\t2', '蓝\t6'],
  ['event.html', '<p>open</p>\n<h1>OPEN</h1>', '<p>open</p>', '<p>closed</p>'],
  ['theme.css', 'body { line-height: 1.6; }', '1.6', '1.7'],
  ['pace.js', 'let delay = 4', '4', '5'],
  ['gate.ts', 'const key = "lock"', '"lock"', '"open"'],
  ['label.py', 'label = "Desk"', 'Desk', 'Desk 2'],
  ['dates.yaml', 'day: friday', 'friday', 'sunday'],
] as const
for (const [name, raw, before, after] of samples)
  test('exact patch proposal, application and undo · ' + name, async (t) => {
    const path = 'archive/' + name,
      source = '\uFEFF' + raw.replaceAll('\n', '\r\n') + '\r\n'
    const a = await scenario(t, name, source, '请把 ' + path + ' 里的这项调为新值，别动其他内容。', [
      read(path),
      edit(path, before, after),
    ])
    assert.equal(a.row?.stage, 'draft', JSON.stringify(a.result.steps))
    assert.ok(a.calls.some((c) => c.tools?.some((tool) => tool.function.name === 'edit_document')))
    assert.equal(a.result.outcome?.state, 'partial')
    assert.equal(readFileSync(a.file, 'utf8'), source)
    assert.ok(a.preview().patch)
    await a.apply()
    assert.equal(readFileSync(a.file, 'utf8'), source.replace(before, after))
    assert.equal(a.work.item(a.taskId).task.outcome?.state, 'delivered')
    await a.apply()
    assert.equal(readFileSync(a.file, 'utf8'), source)
  })
test('a whole file proposal for a structured source uses an approved exact snapshot', async (t) => {
  const path = 'archive/config.json'
  const a = await scenario(
    t,
    'config.json',
    '{"length":30}\n',
    '直接修改 ' + path + '，长度改成 35，其他内容不变。',
    [read(path), { tool: 'write_document', args: { name: path, body: '{"length":35}' } }],
  )
  assert.equal(a.row?.stage, 'draft')
  assert.equal(a.row?.allowCopy, false)
  await a.apply()
  assert.equal(readFileSync(a.file, 'utf8'), '{"length":35}\n')
})
test('an invalid patch or ambiguous fragment cannot take a live document out of pending work', async (t) => {
  const path = 'archive/rack.json',
    src = '{"one":"A","two":"A"}'
  const a = await scenario(t, 'rack.json', src, '修改 ' + path + ' 中的一处数据。', [
    read(path),
    edit(path, 'A', 'B'),
    edit(path, '"two"', 'two'),
  ])
  assert.equal(a.row?.stage, 'missing')
  assert.equal(a.work.item(a.taskId).artifacts.length, 0)
  assert.equal(a.result.outcome?.state, 'partial')
  assert.equal(readFileSync(a.file, 'utf8'), src)
})
test('copy-only instructions remain authoritative regardless of extension or the proposed target', async (t) => {
  const path = 'archive/book.json'
  const a = await scenario(t, 'book.json', '{"s":1}', '只交付副本 book.json，不要修改 ' + path + '。', [
    read(path),
    edit(path, '1', '2'),
    { tool: 'write_document', args: { name: 'book.json', body: '{"s":2}' } },
  ])
  assert.equal(a.row, undefined)
  assert.equal(a.result.outcome?.originals?.at(0)?.stage, 'copy')
  assert.equal(
    readResource(a.db, a.work.item(a.taskId).artifacts[0]!.editions[0]!.resource).toString(),
    '{"s":2}',
  )
  assert.equal(readFileSync(a.file, 'utf8'), '{"s":1}')
})

test('a large connected source has one capability limit across proposals, aliases and tools', async (t) => {
  const name = 'rates.txt',
    path = 'archive/' + name,
    source = '2024\n' + 'a'.repeat(525000)
  const a = await scenario(t, name, source, '修改 ' + path + ' 里面的年份为 2027。', [
    read(path),
    edit(path, '2024', '2027'),
    { tool: 'write_document', args: { target: name, name, body: '2027' } },
    edit(name, '2024\n', '2027\n'),
  ])
  assert.match(a.row?.unavailable ?? '', /512 KB/)
  assert.match(a.result.outcome?.remaining.find((o) => o.kind === 'edit')?.detail ?? '', /512 KB/)
  assert.equal(
    a.result.steps.filter((s) => s.status === 'error').length,
    2,
    JSON.stringify(a.result.steps.map((s) => s.summary)),
  )
  assert.equal(a.result.steps.at(-1)?.failure?.count, 2)
  assert.equal(a.work.item(a.taskId).artifacts.length, 0)
  assert.equal(readFileSync(a.file, 'utf8'), source)
})
test('a copy can be accepted when a mixed-EOL source cannot be installed, never applied', async (t) => {
  const name = 'catalog.txt',
    path = 'archive/' + name,
    source = 'a\r\nb\n'
  const a = await scenario(t, name, source, '请修改 ' + path + ' 第二行。', [
    read(path),
    { tool: 'write_document', args: { name, body: 'a\nB\n' } },
  ])
  assert.match(a.row?.unavailable ?? '', /混合换行/)
  assert.equal(a.row?.stage, 'draft')
  assert.equal(a.result.outcome?.state, 'partial')
  assert.equal(a.result.outcome?.originals?.at(0)?.stage, 'copy')
  assert.throws(a.preview, /不能可靠写回/)
  const command = {
    kind: 'original.accept',
    turnId: a.result.id,
    taskId: a.taskId,
    sourceId: a.row!.source!.id,
    version: 1,
  } as const
  assert.throws(() => a.send({ ...command, version: 2 }))
  a.send(command)
  assert.equal(a.work.item(a.taskId).task.outcome?.state, 'delivered')
  assert.equal(readFileSync(a.file, 'utf8'), source)
})
test('a unique basename can identify the full path the person requested and the agent read', async (t) => {
  const a = await scenario(t, 'roster.json', '{"name":"Pat"}', '修改 archive/roster.json 中的名字。', [
    read('archive/roster.json'),
    edit('roster.json', 'Pat', 'Lee'),
  ])
  assert.equal(a.row?.stage, 'draft')
  await a.apply()
  assert.equal(readFileSync(a.file, 'utf8'), '{"name":"Lee"}')
})
