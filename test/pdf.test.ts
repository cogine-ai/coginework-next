import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { chatService, connection } from './fixtures/chat-service.ts'
import { temp, until } from './helpers.ts'
import { formFixture } from './fixtures/form.ts'
import { readPdf, renderPdfPage, fillPdf } from '../src/host/files/pdf.ts'
import { displayValue } from '../src/protocol/pdf.ts'

test('PDF choices preserve export IDs and labels, repeated names keep independent values and originals reopen', async () => {
  const before = formFixture()
  const page = await renderPdfPage(before, 1)
  assert.equal(page.total, 2)
  assert.equal(page.fields.length, 5)
  assert.equal(page.fields[0]?.label, 'Exhibitor reference')
  assert.match(page.text, /Exhibitor registration/)
  assert.match(page.image, /^data:image\/png;base64,/)
  assert.equal(displayValue(page.fields[1]!), 'South')
  assert.ok(page.fields[4]?.locked)
  const contents = await readPdf(before)
  assert.match(contents, /KEEP-37/)
  assert.match(contents, /wk_b/)
  assert.match(contents, /Printmaking/)
  const { file } = await fillPdf(before, [
    { key: '1.9R', values: ['南湖艺术家 李明'] },
    { key: '1.10R', values: ['E'] },
    { key: '1.11R', values: ['wk_b'] },
    { key: '1.12R', values: ['On'] },
  ])
  const next = await renderPdfPage(file, 1)
  assert.deepEqual(
    next.fields.map((f) => f.values),
    [['南湖艺术家 李明'], ['E'], ['wk_b'], ['On'], ['KEEP-37']],
  )
  assert.equal(displayValue(next.fields[1]!), 'East')
  assert.equal(displayValue(next.fields[2]!), 'Printmaking')
  assert.equal(displayValue(next.fields[3]!), '已勾选')
  assert.deepEqual((await renderPdfPage(file, 2)).fields[0]?.values, ['SECOND'])
  assert.deepEqual(before, formFixture())
  const { file: cleared } = await fillPdf(file, [
    { key: '1.12R', values: ['Off'] },
    { key: '1.9R', values: [''] },
  ])
  assert.deepEqual(
    (await renderPdfPage(cleared, 1)).fields.map((f) => f.values),
    [[''], ['E'], ['wk_b'], ['Off'], ['KEEP-37']],
  )
})
test('reject unknown and repeated targets, invalid exports and uneditable PDF widgets without writing a copy', async () => {
  for (const changes of [
    [{ key: '2.9R', values: ['other page'] }],
    [{ key: '1.10R', values: ['East'] }],
    [{ key: '1.9R', values: ['too long '.repeat(10)] }],
    [{ key: '1.13R', values: ['tampered'] }],
    [
      { key: '1.9R', values: ['a'] },
      { key: '1.9R', values: ['b'] },
    ],
    [{ key: '1.12R', values: ['true'] }],
    [{ key: '1.10R', values: ['S'] }],
  ]) {
    await assert.rejects(fillPdf(formFixture(), changes), /字段|选项|更改|修改|重复|勾选/)
  }
  await assert.rejects(renderPdfPage(formFixture(), 3), /页/)
})

test('PDF edits make an independent copy and serialize competing writers at commit time', async (t) => {
  const root = temp(t)
  const host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  t.after(() => host.close())
  const api = new Client(host.url, host.secret)
  const home = await api.home()
  const send = (action: Action) => api.dispatch(envelope(home, action))
  const source = await api.upload('登记.pdf', formFixture())
  const unrelated = await api.upload('另一个任务.pdf', formFixture())
  const { taskId } = await send({
    kind: 'task.start',
    agentId: 'default',
    text: '/笔记 华东艺术展',
    files: [source.id],
  })
  assert.ok(taskId)
  await until(async () => !(await api.item(taskId)).task.active)
  const edit = {
    kind: 'pdf.fill' as const,
    taskId,
    source: source.id,
    edits: [{ key: '1.10R', values: ['E'] }],
  }
  await assert.rejects(send({ ...edit, source: unrelated.id }), /找不到原始文件/)
  const cmd = envelope(home, edit)
  const [first, again] = await Promise.all([api.dispatch(cmd), api.dispatch(cmd)])
  assert.deepEqual(first, again)
  assert.equal(first.revision, 1)
  const current = async () => (await api.item(taskId)).artifacts.find((a) => a.id === first.entityId)!
  const copy = await current()
  assert.equal(copy.derivedFrom?.resource.id, source.id)
  assert.equal(copy.name, '登记 · 已填写.pdf')
  const next = copy.editions[0]!.resource
  assert.deepEqual((await api.pdfPage(next.id, 1)).fields[1]?.values, ['E'])
  const write = (value: string) =>
    send({
      ...edit,
      source: next.id,
      base: { artifactId: copy.id, version: 1 },
      edits: [{ key: '2.14R', values: [value] }],
    })
  const outcome = await Promise.allSettled([write('A'), write('B')])
  assert.equal(outcome.filter((r) => r.status === 'fulfilled').length, 1)
  assert.match(String(outcome.find((r) => r.status === 'rejected')?.reason), /其他设备已更新/)
  assert.deepEqual(await api.dispatch(cmd), first)
  const result = await current()
  assert.equal(result.version, 2)
  assert.equal(result.editions.length, 2)
  const last = result.editions[1]!.resource
  assert.deepEqual((await api.pdfPage(last.id, 2)).fields[0]?.values, [
    outcome[0]!.status === 'fulfilled' ? 'A' : 'B',
  ])
  assert.deepEqual((await api.pdfPage(next.id, 2)).fields[0]?.values, ['SECOND'])
  assert.deepEqual(Buffer.from(await api.download(source.id)), formFixture())
})

test('Pi receives PDF keys and export IDs, generates the requested PDF only once and keeps tools contextual', async (t) => {
  const observed: string[] = []
  const service = await chatService((req, index) => {
    const hasTool = req.tools?.some((r) => r.function.name === 'fill_pdf')
    if (hasTool) observed.push('offered')
    if (index === 0) return { text: '你好' }
    if (index === 1) return { tool: 'read_material', args: { source: '1' } }
    if (index === 2) {
      observed.push(req.messages.at(-1)?.content ?? '')
      return { tool: 'fill_pdf', args: { source: '1', edits: [{ key: '1.11R', values: ['wk_b'] }] } }
    }
    return { text: '已完成' }
  })
  const host = await startHost({ root: temp(t), port: 0, modelEnv: { CW_OLLAMA: '0' } })
  t.after(async () => {
    await host.close()
    await service.close()
  })
  const api = new Client(host.url, host.secret)
  await api.changeModels(connection(service.baseUrl))
  const home = await api.home()
  async function run(a: Action) {
    const { taskId } = await api.dispatch(envelope(home, a))
    return until(async () => {
      const item = await api.item(taskId!)
      return !item.task.active && item
    })
  }
  await run({ kind: 'task.start', agentId: 'default', text: '你好' })
  assert.equal(observed.length, 0)
  const source = await api.upload('登记.pdf', formFixture())
  const item = await run({
    kind: 'task.start',
    agentId: 'default',
    text: '帮我选版画工作坊',
    required: 'pdf',
    files: [source.id],
  })
  assert.equal(item.task.status, 'done', item.turns[0]?.error)
  assert.equal(observed[0], 'offered')
  assert.match(observed[2]!, /1\.11R.+wk_b.+Printmaking/)
  assert.equal(item.artifacts.length, 1)
  const copy = item.artifacts[0]!
  assert.equal(copy.derivedFrom?.resource.id, source.id)
  const page = await api.pdfPage(copy.editions[0]!.resource.id, 1)
  assert.equal(displayValue(page.fields[2]!), 'Printmaking')
})

test('rotated multi-select forms preserve option order and omit hidden and password fields in every view', async () => {
  const data = formFixture((object, id) => {
    if (id === 5) return object.replace('/Annots', '/Rotate 90 /Annots')
    if (id === 11) return object.replace('/FT /Ch', '/FT /Ch /Ff 2097152')
    if (id === 13) return object.replace('/F 4', '/F 6')
    if (id === 14) return object.replace('/FT /Tx', '/FT /Tx /Ff 8192')
    return object
  })
  const page = await renderPdfPage(data, 1)
  assert.ok(page.width > page.height)
  assert.equal(page.fields.length, 4)
  assert.equal(page.fields[2]?.type, 'multi')
  const [left, top, width, height] = page.fields[0]!.box
  assert.ok(left > 70 && top < 10 && width < 6 && height > 80)
  assert.doesNotMatch(await readPdf(data), /KEEP-37|SECOND/)
  assert.deepEqual((await renderPdfPage(data, 2)).fields, [])
  await assert.rejects(fillPdf(data, [{ key: '2.14R', values: ['not allowed'] }]), /隐藏/)
  const result = await fillPdf(data, [{ key: '1.11R', values: ['wk_c', 'wk_a'] }])
  const updated = await renderPdfPage(result.file, 1)
  assert.deepEqual(updated.fields[2]?.values, ['wk_a', 'wk_c'])
  assert.equal(displayValue(updated.fields[2]!), 'Glass、Painting')
})
test('a form with dynamic calculation is view-only and cannot produce a misleading draft', async () => {
  const data = formFixture((o, id) =>
    id !== 9
      ? o
      : o.replace('/FT /Tx', '/FT /Tx /AA << /C << /S /JavaScript /JS (event.value = 7) >> >>'),
  )
  assert.match((await renderPdfPage(data, 1)).readOnly ?? '', /动态计算/)
  await assert.rejects(fillPdf(data, [{ key: '1.9R', values: ['no'] }]), /动态计算/)
})
