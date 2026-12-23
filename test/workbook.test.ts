import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createModels } from '@earendil-works/pi-ai/models'
import { catalogFor } from '../src/host/runtime/models.ts'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/commands.ts'
import {
  adjustReport,
  readWorkbook,
  summarize,
  workbook,
  officeParts,
} from '../src/host/files/tables.ts'
import { temp, until } from './helpers.ts'

test('concurrent order corrections keep formulas, original, totals and replay receipts across restart', async (t) => {
  const options = { root: temp(t), port: 0, catalog: catalogFor(createModels()) }
  let host = await startHost(options)
  t.after(() => host.close())
  const api = new Client(host.url, host.secret)
  const home = await api.home()
  const file = await api.upload('净额 & 复算.csv', readFileSync('examples/materials/orders.csv'))
  const taskId = (
    await api.dispatch(
      envelope(home, { kind: 'task.start', agentId: 'default', text: '/表格 华东', files: [file.id] }),
    )
  ).taskId!
  const original = await until(async () => (await api.item(taskId)).artifacts[0])
  const bytes = await api.download(original.editions[0]!.resource.id)
  const edit = {
    kind: 'workbook.adjust',
    taskId,
    artifactId: original.id,
    version: 1,
    row: 6,
    order: 'A102',
    gross: '850',
    refund: '50',
  } as const
  await assert.rejects(api.dispatch(envelope(home, { ...edit, order: 'A101' })), /订单/)
  await assert.rejects(api.dispatch(envelope(home, { ...edit, refund: '5.331' })), /两位小数/)
  await assert.rejects(api.dispatch(envelope(home, { ...edit, row: 9, order: '总计' })), /订单/)
  const once = envelope(home, edit)
  const accepted = await Promise.all([api.dispatch(once), api.dispatch(once)])
  assert.deepEqual(accepted[0], accepted[1])
  assert.equal(accepted[0]!.revision, 2)
  const report = (await api.item(taskId)).artifacts[0]!
  const changed = report.editions[1]!
  assert.deepEqual(changed.adjustment, {
    row: 6,
    order: 'A102',
    previous: { gross: 850, refund: 0 },
    next: { gross: 850, refund: 50 },
    total: 2300,
  })
  const data = await api.download(changed.resource.id)
  const rows = readWorkbook(data)
  assert.deepEqual(rows[5], ['A102', '华东', '服务', '850', '50', '800'])
  assert.equal(rows[8]![5], '2300')
  assert.equal(rows[11]![1], '1500')
  assert.deepEqual(rows[12], ['服务', '800', '1150', '350', '2'])
  const xml = officeParts(data, (p) => p.endsWith('sheet1.xml'))['xl/worksheets/sheet1.xml']!
  assert.match(xml, /<f>D6-E6<\/f>/)
  assert.match(xml, /<f>SUM\(F5:F8\)<\/f>/)
  assert.match(xml, /<f>SUMPRODUCT\(F5:F8,1\*EXACT\(C5:C8,A12\)\)<\/f>/)
  assert.match(xml, /<f>SUMPRODUCT\(1\*EXACT\(C5:C8,A13\)\)<\/f>/)
  const edits = await Promise.allSettled(
    ['16.27', '56.03'].map((refund) => api.dispatch(envelope(home, { ...edit, version: 2, refund }))),
  )
  assert.equal(edits.filter((r) => r.status === 'fulfilled').length, 1)
  const conflict = edits.find((r) => r.status === 'rejected')
  assert.match(conflict?.reason.message, /已有新版本/)
  await host.close()
  host = await startHost(options)
  const reopened = new Client(host.url, host.secret)
  assert.deepEqual(await reopened.dispatch(once), accepted[0])
  assert.deepEqual(await reopened.download(original.editions[0]!.resource.id), bytes)
  const latest = (await reopened.item(taskId)).artifacts[0]!
  assert.equal(latest.version, 3)
  const values = readWorkbook(await reopened.download(latest.editions[2]!.resource.id))
  assert.equal(values[8]![5], edits[0]!.status === 'fulfilled' ? '2333.73' : '2293.97')
  assert.equal(values[1]![0]!.split('手动修订').length, 2)
})

test('template recognizes orders named 总计 and preserves cents and escaped labels', () => {
  const rows = summarize([
    ['编号', '分类', '金额'],
    ['总计', 'A&B', '-0.01'],
    ['03', '*~?', '3.43'],
  ])
  const original = workbook(rows, '一 < 二')
  const changed = adjustReport(original, { row: 5, order: '总计', gross: '￥1,202.05', refund: '0.01' })
  const values = readWorkbook(changed.file)
  assert.equal(values[4]![2], 'A&B')
  assert.equal(values[4]![5], '1202.04')
  assert.equal(values[6]![5], '1205.47')
  assert.match(values[1]![0]!, /一 < 二/)
})
