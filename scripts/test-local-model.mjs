import { receipts, verifyReading, question } from './receipt-sample.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { discoverModels } from '../src/host/runtime/models.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { diagnostics } from '../src/host/diagnostics.ts'
import { formFixture } from '../test/fixtures/form.ts'
import { pdfPage, preview } from '../src/host/files/documents.ts'
import { Work } from '../src/host/work.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { envelope } from '../src/protocol/commands.ts'
import { templates } from '../src/protocol/shortcuts.ts'
import { attach, readResource } from '../src/host/files/resources.ts'
import { officeParts, readWorkbook } from '../src/host/files/tables.ts'

const catalog = await discoverModels({})
const requested = process.argv.slice(2).find((v) => !v.startsWith('--'))
const selected = catalog.list.find(
  (m) => m.id.startsWith('ollama/') && m.local && (!requested || m.id === requested),
)
assert.ok(selected, 'This check needs an existing local Ollama chat model. No model was downloaded.')
const out = resolve(process.env.CW_EVIDENCE || 'artifacts', 'local-model')
mkdirSync(out, { recursive: true })
const folder = mkdtempSync(join(tmpdir(), 'cw-ollama-'))
const db = new Store(folder)
const work = new Work(db, catalog)
let runtime = await openRuntime(work)
const send = (a) => work.dispatch(localOwner, envelope(db.identity, a))
async function run(name, text, extras = {}, stop = false) {
  const start = performance.now()
  let first, firstProgress, firstText
  const phases = []
  const off = db.subscribe((e) => {
    if (e.type !== 'live') return
    const ms = performance.now() - start
    if (e.modelWait || e.text || e.step) firstProgress ??= ms
    if (e.text || e.step) first ??= ms
    if (e.text) firstText ??= ms
    const phase = e.modelWait?.phase ?? (e.step ? 'tool' : e.text ? 'text' : undefined)
    if (phase && phase !== phases.at(-1)?.phase) phases.push({ phase, ms })
  })
  try {
    const { taskId, turnId } = send({
      ...(extras.taskId ? { kind: 'task.send' } : { kind: 'task.start', agentId: 'default' }),
      model: selected.id,
      text,
      ...extras,
    })
    if (stop) {
      await delay(600)
      send({ kind: 'run.stop', taskId, turnId })
    }
    while (work.item(taskId).task.active && performance.now() - start < 180000) {
      if (work.item(taskId).task.status === 'waiting') break
      await delay(80)
    }
    const item = work.item(taskId)
    const turn = item.turns.find((t) => t.id === turnId)
    const timing = {
      model: turn.model,
      selectedModel: selected.id,
      firstProgressMs: firstProgress,
      firstMs: first,
      firstTextMs: firstText,
      phases,
      totalMs: performance.now() - start,
      status: turn.status,
      steps: turn.steps.map((s) => [s.name, s.status]),
      usage: turn.usage,
    }
    const report = diagnostics(db, taskId, turnId)
    writeFileSync(join(out, name + '.json'), JSON.stringify({ timing, item, report }, null, 2))
    console.log(name, timing, turn.reply.slice(0, 196), turn.error ?? '')
    assert.equal(turn.status, stop ? 'stopped' : 'done')
    return item
  } finally {
    off()
  }
}
function checkReport(item, file, row, expected) {
  const book = item.artifacts.find((a) => a.kind === 'workbook')
  assert.ok(book, 'No workbook delivered')
  const content = readResource(db, book.editions[0].resource)
  const table = readWorkbook(content)
  assert.equal(table[row - 1][5], expected)
  assert.ok(item.turns[0].reply.replaceAll(',', '').includes(expected))
  writeFileSync(join(out, file), content)
  return table
}

try {
  const visionOnly = process.argv.includes('--vision')
  const office = process.argv.includes('--office')
  const analysis = process.argv.includes('--analysis')
  const skillCheck = process.argv.includes('--skills')
  const poster = process.argv.includes('--poster')
  const form = process.argv.includes('--pdf')
  const find = process.argv.includes('--find')
  const amounts = process.argv.includes('--amounts')
  if (
    !visionOnly &&
    ((!analysis && !office && !skillCheck && !poster && !form && !find && !amounts) ||
      process.argv.includes('--full'))
  ) {
    const ref = attach(db, 'orders.csv', readFileSync('examples/materials/orders.csv'))
    const first = await run(
      'result',
      '请按类别汇总附件中华东的净额（原金额扣除退款），交付一份可复算的 Excel 表格，并告诉我净额是多少。',
      { files: [ref.id] },
    )
    const orders = checkReport(first, 'east.xlsx', 9, '2350')
    assert.deepEqual(orders[8].slice(3), ['2950', '600', '2350'])
    assert.deepEqual(orders[12], ['服务', '850', '1150', '300', '2'])
    if (process.argv.includes('--full')) {
      const methodId = send({
        kind: 'method.save',
        revision: 0,
        agentId: 'default',
        enabled: true,
        sourceTask: first.task.id,
        name: templates.表格.name,
        description: '复核订单净额',
        instructions: templates.表格.instructions,
        shortcut: '表格',
      }).entityId
      await runtime.close()
      runtime = await openRuntime(work)
      const second = attach(db, 'orders.csv', readFileSync('examples/next_month.csv'))
      const next = await run(
        'repeat',
        '这是下个月的数据，这次只看华北。按保存的方法交付表格，并告诉我结果。',
        { methodId, files: [second.id] },
      )
      assert.notEqual(first.task.id, next.task.id)
      assert.equal(next.turns[0].method.id, methodId)
      const sheet = checkReport(next, 'north.xlsx', 7, '3250')
      assert.deepEqual([sheet[4][0], sheet[5][0]], ['B104', 'B106'])
      assert.ok(!JSON.stringify(sheet).includes('A102'))
      const simple = await run('simple', '只用一句话回答，星期一的后一天是星期几？')
      assert.equal(simple.turns[0].steps.length, 0)
      assert.match(simple.turns[0].reply, /二|Tuesday/i)
    }
  }
  if (amounts) {
    // A correct net can hide a missed, fully refunded order. Inspect the
    // actual answer in addition to the formulas and cached workbook values.
    const ref = attach(db, 'orders.csv', readFileSync('examples/materials/orders.csv'))
    const item = await run(
      'amounts',
      '用附件制作华东订单的可复算净额明细工作簿。答复用一张表，依次列出类别、笔数、原金额、退款、净额，最后一行列合计。金额用元。',
      { files: [ref.id], required: 'workbook' },
    )
    const sheet = checkReport(item, 'amounts.xlsx', 9, '2350')
    const answer = item.turns[0].reply.replaceAll(',', '').split('\n')
    for (const [label, values] of [
      ['软件', [2, 1800, 300, 1500]],
      ['服务', [2, 1150, 300, 850]],
      ['合计|总计|全部', [4, 2950, 600, 2350]],
    ]) {
      assert.ok(
        answer.some(
          (line) =>
            new RegExp(label).test(line) &&
            JSON.stringify((line.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)) ===
              JSON.stringify(values),
        ),
        '核对答复中的 ' + label + ' 笔数、原金额、退款及净额',
      )
    }
    assert.deepEqual(sheet[8].slice(3), ['2950', '600', '2350'])
    assert.deepEqual(sheet[11], ['软件', '1500', '1800', '300', '2'])
    assert.deepEqual(sheet[12], ['服务', '850', '1150', '300', '2'])
  }
  if (find) {
    const source = receipts(true)
    assert.ok(source.length > 2500000)
    writeFileSync(join(out, 'receipts.csv'), source)
    const input = attach(db, '回款记录.csv', source)
    const item = await run('find', question, { files: [input.id] })
    assert.ok(!item.turns[0].sample)
    verifyReading(item.turns[0], input.id)
  }
  if (visionOnly || process.argv.includes('--full')) {
    await run('cancel', '写一篇完整的长篇科幻小说，按章节展开。', {}, true)
    if (visionOnly) assert.ok(selected.vision)
    if (selected.vision)
      for (const [i, number] of ['3718', '8426', '5192'].entries()) {
        const { createCanvas } = await import('@napi-rs/canvas')
        const canvas = createCanvas(600, 180)
        const paint = canvas.getContext('2d')
        paint.fillStyle = '#ffffff'
        paint.fillRect(0, 0, 600, 180)
        paint.fillStyle = '#171d2c'
        paint.font = 'bold 72px Arial'
        paint.fillText('PO ' + number, 65, 114)
        const png = canvas.toBuffer('image/png')
        writeFileSync(join(out, 'order-' + i + '.png'), png)
        const image = attach(db, 'card.png', png)
        const vision = await run('vision-' + i, '只回复图片上的四位数字。', { files: [image.id] })
        assert.ok(vision.turns[0].reply.includes(number), 'Unexpected recognition for case ' + i)
      }
  }
  if (skillCheck) {
    const id = 'monthly-close'
    const base = join('examples', 'skills', id)
    const view = await runtime.manageExtensions({
      kind: 'skill',
      id,
      revision: runtime.extensionView.revision,
      markdown: readFileSync(join(base, 'SKILL.md'), 'utf8'),
      documents: ['references/refunds.md', 'templates/review.csv'].map((path) => ({
        path,
        text: readFileSync(join(base, path), 'utf8'),
      })),
    })
    const version = view.entries.find((e) => e.id === id && e.source === 'skill')?.version
    assert.ok(version)
    const review = await run(
      'skill',
      '仅按指定技能的规则判断一笔 2 月 28 日已发起、3 月 1 日才到账的退款计入哪个月。给出规则编号和结论。',
      { skill: { id, version } },
    )
    const result = review.turns[0]
    assert.ok(result.steps.some((s) => s.name === 'read_skill' && s.status === 'done'))
    assert.match(result.reply, /R-042/i)
    assert.match(result.reply, /(?:0?3|三)\s*月/)
  }
  if (analysis) {
    const input = attach(db, '团队工时.csv', readFileSync('examples/hours.csv'))
    const item = await run(
      'hours',
      '只统计状态为已确认的工作，按团队汇总费用（每条工时乘以单价后求和），再求各团队平均工时。交付一份可复算的 Excel，并告诉我所有团队的总费用。',
      { files: [input.id], required: 'workbook' },
    )
    const resource = db.require('resources', item.turns[0].verified.resourceId)
    const bytes = readResource(db, resource)
    writeFileSync(join(out, 'hours.xlsx'), bytes)
    const rows = readWorkbook(bytes)
    assert.ok(rows.some((line) => line.includes('制作') && line.includes('1180') && line.includes('3')))
    assert.ok(rows.some((line) => line.includes('策划') && line.includes('320') && line.includes('2')))
    assert.ok(rows.some((line) => line.includes('1500') && line.includes('2.75')))
    assert.ok(item.turns[0].reply.replaceAll(',', '').includes('1500'))
    const report = item.artifacts.find((a) => a.editions.some((e) => e.resource.id === resource.id))
    const edition = report.editions.find((e) => e.resource.id === resource.id)
    const confirmed = edition.analysis.filters.findIndex(
      (f) => f.column === '状态' && f.value === '已确认',
    )
    assert.ok(confirmed >= 0, 'expected an explicit confirmed-only predicate')
    const methodId = send({
      kind: 'method.save',
      agentId: 'default',
      name: '按团队复核工时',
      description: '',
      instructions: '核对本次表头',
      revision: 0,
      enabled: true,
      sourceTask: item.task.id,
      fromTable: { artifactId: report.id, version: edition.version, keep: [confirmed] },
    }).entityId
    const next = attach(db, '下月工时.csv', readFileSync('examples/hours-next.csv'))
    const repeated = await run('hours-repeat', '', { files: [next.id], methodId })
    const result = repeated.turns[0]
    assert.equal(result.model, 'workbench')
    assert.equal(result.usage, undefined)
    const fresh = readResource(db, db.require('resources', result.verified.resourceId))
    assert.ok(
      readWorkbook(fresh).some((r) => r.includes('全部记录') && r.includes('1390') && r.includes('3')),
    )
    writeFileSync(join(out, 'hours-repeat.xlsx'), fresh)
  }
  if (poster) {
    const { createCanvas } = await import('@napi-rs/canvas')
    const { parseCanvas, packProject } = await import('../src/host/files/projects.ts')
    const { photos } = await import('../src/protocol/design.ts')
    const { digest } = await import('../src/host/store.ts')
    const fixtures = ['#1f6688', '#c24231', '#256844'].map((color, index) => {
      const canvas = createCanvas(350, 250)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 350, 250)
      ctx.fillStyle = '#fff2cb'
      ctx.beginPath()
      ctx.arc(75 + index * 82, 100, 48, 0, 2 * Math.PI)
      ctx.fill()
      return attach(db, '旅行.png', canvas.toBuffer('image/png'))
    })
    const creation = await run(
      'poster',
      '用我刚提供的两张图片做一张可继续编辑的海报，标题用「海边的光」，副标题用「摄影展」。两张都用，保持上传顺序。',
      { required: 'design', files: fixtures.slice(0, 2).map((r) => r.id) },
    )
    const art = creation.artifacts.find((a) => a.kind === 'design')
    const doc = parseCanvas(readResource(db, art.editions.at(-1).resource))
    assert.deepEqual(
      photos(doc).map((l) => l.source.id),
      fixtures.slice(0, 2).map((r) => r.id),
    )
    const title = doc.layers.find((l) => l.type === 'text')
    assert.ok(title.text.includes('海边的光'))
    title.text = '我手工写的标题'
    send({
      kind: 'artifact.edit',
      taskId: creation.task.id,
      artifactId: art.id,
      version: 1,
      text: JSON.stringify(doc),
    })
    const edited = await run(
      'replace-photo',
      '请只把海报里第二张图片换成这次上传的新图，保留我手工调整的标题和其他排版，交付新版工程。',
      { required: 'design', taskId: creation.task.id, files: [fixtures[2].id] },
    )
    const current = edited.artifacts.find((a) => a.id === art.id)
    assert.equal(current.version, 3)
    const actual = parseCanvas(readResource(db, current.editions.at(-1).resource))
    const replacement = fixtures[2]
    photos(doc)[1].source = {
      id: replacement.id,
      hash: replacement.hash,
      name: replacement.name,
      mime: replacement.mime,
    }
    assert.deepEqual(actual, doc)
    const archive = packProject(db, art.id, current.version)
    assert.equal(edited.turns.at(-1).verified.archive.hash, digest(archive))
    writeFileSync(join(out, 'exhibition.cw.zip'), archive)
  }
  if (form) {
    const ref = attach(db, '展位登记.pdf', formFixture())
    const item = await run(
      'pdf',
      '请填好附件第一页的展位登记表。参展编号填“南湖艺术家 李明”，地区选东部 East，工作坊选版画 Printmaking，勾选需要电源。第二页和其他内容保持原样，给我填好后的 PDF。',
      { files: [ref.id], required: 'pdf' },
    )
    const file = item.artifacts.find((a) => a.derivedFrom?.resource.id === ref.id)?.editions[0]
      ?.resource
    assert.ok(file)
    writeFileSync(join(out, 'exhibitor.pdf'), readResource(db, file))
    assert.deepEqual(
      (await pdfPage(db, file, 1)).fields.map((f) => f.values),
      [['南湖艺术家 李明'], ['E'], ['wk_b'], ['On'], ['KEEP-37']],
    )
    assert.deepEqual((await pdfPage(db, file, 2)).fields[0]?.values, ['SECOND'])
  }
  if (office) {
    for (const [required, format, title] of [
      ['word', 'docx', 'Word 文档'],
      ['presentation', 'pptx', 'PowerPoint 演示'],
    ]) {
      const item = await run(
        format,
        '请把以下记录做成一份很短的' +
          title +
          '，用标题和两行表格，一次交付。华东订单复核，净额 2350 元。软件 1500 元，服务 850 元。仅用给定数据。',
        { required },
      )
      const delivered = item.turns[0].verified
      assert.ok(delivered?.name.toLowerCase().endsWith('.' + format))
      const data = db.require('resources', delivered.resourceId)
      const bytes = readResource(db, data)
      writeFileSync(join(out, 'delivered.' + format), bytes)
      const pages = Object.values(
        officeParts(bytes, (n) => n === 'word/document.xml' || /^ppt\/slides\/slide\d+\.xml$/.test(n)),
      )
      assert.ok(
        pages.some((xml) => /<(w|a):tbl>/.test(xml)),
        'A native table was expected in ' + format,
      )
      const body = await preview(db, data)
      assert.equal(body.kind, 'text')
      for (const input of ['华东', '2350', '1500', '850'])
        assert.ok(body.text.replaceAll(',', '').includes(input), input)
    }
  }
} finally {
  await runtime.close()
  db.close()
  rmSync(folder, { recursive: true, force: true })
}
