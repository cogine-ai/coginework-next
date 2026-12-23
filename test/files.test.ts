import test from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Store } from '../src/host/store.ts'
import { connectRoot, scanRoot, capture, readResource } from '../src/host/files/resources.ts'
import { parseTable, summarize, workbook, readWorkbook } from '../src/host/files/tables.ts'
import { temp } from './helpers.ts'
test('root and version survive a move, same-name files never shadow one another', (t) => {
  const folder = temp(t)
  const db = new Store(join(folder, 'data'))
  t.after(() => db.close())
  for (const name of ['materials', 'delivery']) {
    mkdirSync(join(folder, name))
    copyFileSync('examples/' + name + '/orders.csv', join(folder, name, 'orders.csv'))
  }
  const home = connectRoot(db, join(folder, 'materials')),
    other = connectRoot(db, join(folder, 'delivery'))
  assert.equal(scanRoot(db, home.id, '').files[0]!.path, 'orders.csv')
  const a = capture(db, home.id, 'orders.csv'),
    b = capture(db, other.id, 'orders.csv')
  assert.notEqual(a.id, b.id)
  writeFileSync(join(folder, 'materials', 'orders.csv'), 'replaced')
  assert.notEqual(capture(db, home.id, 'orders.csv').id, a.id)
  assert.equal(readResource(db, a).toString(), readFileSync('examples/materials/orders.csv', 'utf8'))
  assert.throws(() => capture(db, home.id, '../delivery/orders.csv'))
  if (process.platform !== 'win32') {
    symlinkSync(join(folder, 'delivery'), join(folder, 'materials', 'link'))
    assert.throws(() => capture(db, home.id, 'link/orders.csv'))
  }
})
test('CSV and TSV, header permutation, refunds, decimals, escaped strings and formulas', () => {
  const rows = parseTable('orders.csv', readFileSync('examples/materials/orders.csv'))
  const net = summarize(rows, '华东')
  assert.equal(net.summary.net, 2350)
  assert.equal(summarize(rows, '').summary.net, 17300)
  assert.equal(
    summarize(parseTable('next.csv', readFileSync('examples/next_month.csv')), '华北').summary.net,
    3250,
  )
  const file = workbook(net, 'orders.csv')
  const preview = readWorkbook(file)
  assert.equal(preview[5]?.[4], '0')
  assert.equal(preview[8]?.[5], '2350')
  const tricky = parseTable(
    'expense.tsv',
    Buffer.from('项目\t金额\t退款\t地区\r\n"苹果, & 蜂蜜"\t12.45\t0.04\t南区\r\n'),
  )
  assert.equal(summarize(tricky, '南区').summary.net, 12.41)
  assert.throws(() =>
    summarize(
      [
        ['价', '价'],
        ['x', '10'],
      ],
      '',
    ),
  )
  assert.throws(() =>
    summarize(
      [
        ['项目', '金额'],
        ['A', 'n/a'],
      ],
      '',
    ),
  )
  assert.throws(() => summarize(rows, '西北'))
})

test('XLSX follows visible tab order and explicit names, never member numbers or a hidden fallback', async () => {
  const { worksheets } = await import('./fixtures/worksheets.ts')
  const { workbookData } = await import('../src/host/files/tables.ts')
  const file = worksheets()
  const data = workbookData(file)
  assert.deepEqual(data.sheets, ['六月 & 上海', 'Orders'])
  assert.equal(data.sheet, '六月 & 上海')
  assert.equal(data.rows[1]![1], '735')
  assert.equal(readWorkbook(file, 'Orders')[4]![5], '100')
  assert.throws(() => readWorkbook(file, '六月'), /未找到此工作表/)
  assert.throws(() => readWorkbook(file, '隐藏'), /未找到此工作表/)
})

test('a fully refunded order contributes to gross, refunds and count even when its net is zero', () => {
  const paid = summarize(
    parseTable('orders.csv', readFileSync('examples/materials/orders.csv')),
    '华东',
  )
  const sheet = readWorkbook(workbook(paid, 'orders.csv'))
  assert.deepEqual(sheet[8]?.slice(3), ['2950', '600', '2350'])
  assert.deepEqual(sheet[10], ['类别', '净额', '原金额', '退款', '笔数'])
  assert.deepEqual(sheet[11], ['软件', '1500', '1800', '300', '2'])
  assert.deepEqual(sheet[12], ['服务', '850', '1150', '300', '2'])
  const sample = summarize([
    ['项目', '金额', '退款'],
    ['A*', '0.29', '0.29'],
    ['A?', '1.70', '0.03'],
    ['A*', '0.02', '0.04'],
  ])
  assert.equal(sample.summary.net, 1.65)
  assert.deepEqual(readWorkbook(workbook(sample, 'units.csv'))[10], [
    'A*',
    '-0.02',
    '0.31',
    '0.33',
    '2',
  ])
  const cancelled = Array.from({ length: 100 }, () => ['A', '999999999999.98', '999999999999.98'])
  assert.throws(() => summarize([['项目', '金额', '退款'], ...cancelled]), /超出范围/)
})
