import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/host/store.ts'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import { address, coordinates } from '../src/protocol/material.ts'
import { excerpt } from '../src/host/files/excerpts.ts'
import { singleLiteral } from '../src/host/runtime/input.ts'
import { preview, locate } from '../src/host/files/documents.ts'
import { attach, readResource } from '../src/host/files/resources.ts'
import { findIn, tablePage, textPage, lookupTable } from '../src/host/files/locate.ts'
import { chatService, connection } from './fixtures/chat-service.ts'
import { temp, until } from './helpers.ts'
import { worksheets } from './fixtures/worksheets.ts'
import { formFixture } from './fixtures/form.ts'

test('literal matches keep offsets across pages, preserve Unicode and report a finite scan', () => {
  const query = '🔎.*+?[]中文'
  const text = ('abc' + query).repeat(23)
  const page = findIn([{ text }], { query, offset: 20 })
  assert.equal(page.count, 23)
  assert.equal(page.hits.length, 3)
  assert.equal(page.hits[0]?.offset, 20 * (3 + query.length) + 3)
  for (const { before, after, match } of page.hits) {
    assert.equal(match, query)
    assert.ok(before.isWellFormed() && after.isWellFormed())
  }
  const repetitive = findIn([{ text: 'a'.repeat(22000) }], { query: 'aa', offset: 9999 })
  assert.ok(repetitive.capped)
  assert.equal(repetitive.count, 10000)
  assert.equal(repetitive.hits.length, 1)
  assert.equal(repetitive.hits[0]?.offset, 19998)
  const partial = lookupTable(
    { rows: [Array(100).fill('z'.repeat(800000))] },
    { query: 'no', offset: 0 },
  )
  assert.ok(partial.kind === 'matches' && partial.notice)
  assert.equal(textPage('a🔎b', 0, 2).text, 'a')
  assert.equal(textPage('a🔎b', 2, 2).text, '🔎b')
  assert.equal(textPage('a🔎b', 1, 1).text, '🔎')
  for (const cell of ['A1', 'Z29', 'AA341', 'FX20001']) {
    const p = coordinates(cell.toLowerCase())!
    assert.equal(address(p.row, p.column), cell)
  }
  for (const cell of ['B0', '_20', 'A03', 'A1:B3', 'A-2', ' 0', 'Z1.1', 'A1$'])
    assert.equal(coordinates(cell), undefined)
})

test('late content is read from the pinned original beyond 2 MB and clipped pages always offer continuation', async (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const prefix = '甲'.repeat(850000) + '🔎'
  const bytes = Buffer.from(prefix + '最终金额 ¥7930')
  const ref = attach(db, '复核.txt', bytes)
  const front = await preview(db, ref)
  assert.equal(front.count, prefix.length + '最终金额 ¥7930'.length)
  const page = await locate(db, ref, { query: '最终金额' })
  assert.ok(page.kind === 'matches')
  assert.equal(page.hits[0]?.offset, prefix.length)
  const back = await preview(db, ref, page.hits[0]!.offset)
  assert.ok(back.kind === 'text')
  assert.equal(back.text, '最终金额 ¥7930')
  assert.match(await excerpt({ db }, ref), /续读 offset=14000/)
  const tools = await excerpt({ db }, ref, { query: '最终金额' })
  assert.match(tools, /字符偏移 850002.+最终金额 ¥7930/)
  assert.ok(tools.length < 500)
  assert.ok(bytes.equals(readResource(db, ref)))
})

test('the page budget never turns nonempty cells into blanks. A1 and search inspect original values', async (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const raw = [
    '工单,说明,金额',
    ...Array.from({ length: 100 }, (_, n) => n + ',' + 'a'.repeat(2980) + ',' + 'b'.repeat(2980)),
    '99X,' + '甲'.repeat(16030) + '蓝莓验收,980',
  ].join('\n')
  const ref = attach(db, '大表.csv', Buffer.from(raw))
  const p = await preview(db, ref)
  assert.ok(p.kind === 'table')
  assert.equal(p.rows.at(-1)?.[1], '…')
  assert.equal(p.rows.at(-1)?.[2], '…')
  assert.ok(p.clipped?.includes('B102'))
  const result = await locate(db, ref, { query: '蓝莓验收' })
  assert.ok(result.kind === 'matches')
  assert.equal(result.hits[0]?.cell, 'B102')
  assert.equal(result.hits[0]?.offset, 16030)
  assert.match(result.hits[0]!.neighbors!, /A102 工单=99X.+C102 金额=980/)
  const first = await locate(db, ref, { cell: 'b102' })
  assert.ok(first.kind === 'cell')
  assert.equal(first.text.length, 14000)
  const next = await locate(db, ref, { cell: first.cell, offset: first.text.length })
  assert.ok(next.kind === 'cell')
  assert.equal(first.text + next.text, '甲'.repeat(16030) + '蓝莓验收')
  assert.match(await excerpt({ db }, ref, { cell: 'B102' }), /续读 offset=14000/)
  const rows = await excerpt({ db }, ref)
  assert.match(rows, /下一行 offset=3\b/)
  const last = await excerpt({ db }, ref, { offset: 101 })
  assert.match(last, /部分内容省略.+B102/)
  assert.match(last, /980/)
  const full = await excerpt({ db }, ref, { query: '蓝莓验收' })
  assert.ok(full.length < 420)
  for (const args of [
    { cell: 'A0' },
    { cell: 'A1', query: 'abc' },
    { cell: 'D1' },
    { query: ' ' },
    { query: 'x'.repeat(161) },
    { query: 'abc', offset: -1 },
  ])
    await assert.rejects(locate(db, ref, args))
  const noisy = tablePage({ rows: [['…', '', '123', 'z'.repeat(3200)]] }, 0, 1)
  assert.deepEqual(noisy.clipped, ['D1'])
})

test('HTTP lookups respect the selected visible worksheet, PDF page boundaries and immutable IDs', async (t) => {
  const host = await startHost({ root: temp(t), port: 0, modelEnv: { CW_OFFLINE: '1' } })
  t.after(() => host.close())
  const api = new Client(host.url, host.secret)
  const book = await api.upload('账单.xlsx', worksheets())
  assert.equal((await api.findInFile(book.id, '981')).count, 0)
  assert.equal((await api.findInFile(book.id, '735')).hits[0]!.cell, 'B2')
  const page = await api.findInFile(book.id, '100', 0, undefined, 'Orders')
  assert.ok(page.hits.some((h) => h.cell === 'F5'))
  assert.equal(page.sheet, 'Orders')
  assert.equal((await api.readCell(book.id, 'F5', 0, undefined, 'Orders')).text, '100')
  await assert.rejects(api.readCell(book.id, 'B2', 0, undefined, '隐藏'), /未找到此工作表/)
  const pdf = await api.upload('样张.pdf', formFixture())
  const hit = (await api.findInFile(pdf.id, 'SECOND')).hits[0]!
  assert.equal(hit.page, 2)
  const extract = await api.preview(pdf.id, hit.offset)
  assert.ok(extract.kind === 'text' && extract.text.startsWith('SECOND'))
  const other = await api.upload(
    '样张.pdf',
    formFixture((s) => s.replace('SECOND', 'FOURTH')),
  )
  assert.equal((await api.findInFile(other.id, 'SECOND')).count, 0)
  assert.equal((await api.findInFile(pdf.id, 'SECOND')).count, 1)
})

test('Pi can locate a late transaction and follow the exact cell. The no-model path can also find it', async (t) => {
  const seen: string[] = []
  const service = await chatService((req, i) => {
    seen.push(JSON.stringify(req.messages.at(-1)?.content))
    if (i === 0) return { tool: 'read_material', args: { source: '1', query: 'ID-K9' } }
    if (i === 1) return { tool: 'read_material', args: { source: '1', cell: 'C504' } }
    return { text: '已查到金额 7930（C504）' }
  })
  const host = await startHost({ root: temp(t), port: 0, modelEnv: { CW_OLLAMA: '0' } })
  t.after(async () => {
    await host.close()
    await service.close()
  })
  const api = new Client(host.url, host.secret)
  await api.changeModels(connection(service.baseUrl))
  const home = await api.home()
  const ref = await api.upload(
    '合同.csv',
    Buffer.from('合同号,项目,金额\n' + '旧,日常,0\n'.repeat(502) + 'ID-K9,到货,7930'),
  )
  async function run(text: string) {
    const { taskId } = await api.dispatch(
      envelope(home, { kind: 'task.start', agentId: 'default', text, files: [ref.id] }),
    )
    return until(async () => {
      const item = await api.item(taskId!)
      return !item.task.active && item
    })
  }
  const model = await run('请根据前面的要求查一下特定合同实收金额')
  assert.equal(model.task.status, 'done', model.turns[0]!.error)
  assert.doesNotMatch(seen[0]!, /7930/)
  assert.match(seen[1]!, /A504.*ID-K9.*C504 金额=7930/)
  assert.match(seen[2]!, /C504.*7930/)
  const local = await run('/阅读 ID-K9')
  assert.match(local.turns[0]!.reply!, /A504.+ID-K9/)
  assert.match(local.turns[0]!.reply!, /C504 金额=7930/)
  assert.equal(seen.length, 3)
  const read = model.turns[0]!.steps[0]!.reading!
  assert.equal(read.resource.id, ref.id)
  assert.equal(read.point.cell, 'A504')
  assert.equal(read.point.query, 'ID-K9')
  assert.deepEqual(local.turns[0]?.steps[0]?.reading, read)
  assert.equal(model.turns[0]!.steps[1]!.reading?.point.cell, 'C504')
  assert.equal(model.turns[0]!.steps[1]!.reading?.point.query, undefined)
})

test('an explicit unambiguous identifier can replace a generic page sample. Never guess between IDs or sheets', () => {
  assert.equal(singleLiteral('查 XQ-73H5 金额。'), 'XQ-73H5')
  assert.equal(singleLiteral('核对「青北店」'), '青北店')
  assert.equal(singleLiteral('货号 "XQ-73H5" 的 XQ-73H5 数量'), 'XQ-73H5')
  for (const text of [
    '核对「青北店」与「青南店」',
    '汇总 2024-02-01 实收',
    '比较 AB341 和 AB341-X',
    'AB341-X 和 AB341',
    '没有指定',
    '请核对 202502',
  ])
    assert.equal(singleLiteral(text), undefined)
  const col = ['编号', '金额'],
    row = ['XQ-73H5', '78431']
  const exact = (rows: string[][], sheets?: string[]) =>
    tablePage({ rows, sheets }, 0, 5, 'XQ-73H5').exact
  assert.deepEqual(exact([col, row])?.fields[1], { cell: 'B2', label: '金额', value: '78431' })
  for (const data of [
    [col, row, row],
    [col, row, ['XQ-73H51', 'x']],
    [col, ['aXQ-73H5']],
    [row, col],
  ])
    assert.equal(exact(data), undefined)
  assert.equal(exact([col, row], ['上海', '杭州']), undefined)
})

test('the row shown during preparation is sent to Pi, kept across a restart, and omitted for ambiguous matches', async (t) => {
  const seen: string[] = []
  const service = await chatService((req) => {
    seen.push(JSON.stringify(req.messages.at(-1)?.content))
    return { text: '已回读' }
  })
  const root = temp(t)
  const start = () => startHost({ root, port: 0, modelEnv: { CW_OLLAMA: '0' } })
  let host = await start()
  t.after(async () => {
    await host.close()
    await service.close()
  })
  const api = new Client(host.url, host.secret)
  await api.changeModels(connection(service.baseUrl))
  const home = await api.home()
  const before = '合同号,实收\n' + '其他,30\n'.repeat(101) + 'QRT-0923,62097\n'
  const ref = await api.upload('明细.csv', Buffer.from(before))
  const duplicate = await api.upload('明细.csv', Buffer.from(before + 'QRT-0923,891\n'))
  async function send(files: string[]) {
    const { taskId } = await api.dispatch(
      envelope(home, { kind: 'task.start', agentId: 'default', text: '查 QRT-0923', files }),
    )
    return until(async () => {
      const item = await api.item(taskId!)
      return !item.task.active && item
    })
  }
  const first = await send([ref.id])
  const sample = first.turns[0]!.sample!
  assert.equal(sample.reading.point.cell, 'A103')
  assert.equal(sample.fields[1]!.value, '62097')
  assert.match(seen[0]!, /B103.+62097/)
  assert.doesNotMatch(seen[0]!, /其他/)
  assert.equal(first.turns[0]!.steps.length, 0)
  for (const list of [[duplicate.id], [ref.id, duplicate.id]]) {
    const result = await send(list)
    assert.equal(result.turns[0]!.sample, undefined)
    assert.doesNotMatch(seen.at(-1)!, /62097/)
  }
  await host.close()
  host = await start()
  const restored = await new Client(host.url, host.secret).item(first.task.id)
  assert.deepEqual(restored.turns[0]!.sample, sample)
})
