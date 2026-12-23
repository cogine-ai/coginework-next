// Real Ollama over the built workbench. A second browser gets explicit
// control of a temporary host. All inputs are repository fixtures.
import { pairedCheck } from './paired-check.mjs'
import { readWorkbook, summarize, parseTable } from '../dist/host/files/tables.js'
import assert from 'node:assert/strict'
import { verifiedFiles, matches, editionOf } from '../dist/protocol/delivery.js'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

await pairedCheck(
  'live-revisions',
  async ({ owner, phone, api, local, button, connect, shot, report, out }) => {
    const both = process.argv.includes('--both-workbooks')
    const explicit = both || process.argv.includes('--require-workbook')
    report.both = both
    report.explicit = explicit
    const start = performance.now()
    const elapsed = () => Math.round(performance.now() - start)
    await owner.evaluate(() => {
      window.cwObservedRetry = false
      new MutationObserver(() => {
        const progress = document.querySelector('.model-progress')?.textContent ?? ''
        if (/重试|第 [2-9] 次尝试/.test(progress)) window.cwObservedRetry = true
      }).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    await owner
      .getByLabel('工作要求')
      .fill('给我一份核对销售订单时的检查清单，按地区、类别、退款和净额分四段，各写两条。')
    await button(owner, '发送').click()
    await owner.waitForURL(/#task=/)
    const task = new URLSearchParams(new URL(owner.url()).hash.slice(1)).get('task')
    assert.ok(task)
    await owner.locator('.model-progress').waitFor()
    report.inferenceStarted = elapsed()
    await connect('control', task)
    const add = async (p, path, text, number) => {
      await p.getByLabel('发送方式').selectOption('patch')
      await p.getByLabel('添加文件', { exact: true }).setInputFiles(path)
      await button(p, '移除 orders.csv').waitFor()
      if (number === 2 && explicit) {
        await button(p, '使用方法').click()
        await p.getByRole('menuitem', { name: /指定交付文件/ }).click()
        await p
          .getByRole('dialog')
          .getByRole('button', { name: /可复算工作簿/ })
          .click()
      }
      await p.getByLabel('工作要求').fill(text)
      await button(p, '应用改口').click()
      await Promise.all(
        [owner, phone].map((q) =>
          q
            .locator('.correction')
            .nth(number - 1)
            .waitFor(),
        ),
      )
    }
    await add(
      owner,
      'examples/delivery/orders.csv',
      '调整要求，不用清单了。请只分析华东订单，原金额减退款，按类别汇总净额。',
      1,
    )
    report.firstCorrectionMs = elapsed()
    await add(
      phone,
      'examples/materials/orders.csv',
      both
        ? '刚才的表已过期。只使用附件 2 的华东数据。分别交付两份可复算的 Excel 工作簿，一份订单净额明细，一份按 category 分组的净额统计，净额为 gross_yuan 减 refund_yuan。告诉我总净额。'
        : '刚才的表已过期。只使用附件 2 的数据，生成可复算的 Excel 工作簿并告诉我总净额。',
      2,
    )
    report.secondCorrectionMs = elapsed()
    assert.equal((await api.item(task)).turns.length, 1)
    await phone.reload()
    await phone.locator('.correction').nth(1).waitFor()
    assert.ok((await api.item(task)).task.active)
    await shot(phone, 'waiting-mobile')
    const ready = phone.locator('.answer .result-file').filter({ hasText: '净额 2,350.00 元' })
    await phone
      .locator('.answer .result-file, .answer [aria-label="复制回答"], .answer .error')
      .first()
      .waitFor({ timeout: 210000 })
    if (await ready.isVisible()) {
      report.fileReadyMs = elapsed()
      report.earlyReport = !!(await api.item(task)).task.active
      if (report.earlyReport) await shot(phone, 'workbook-ready')
    }
    await owner
      .locator('.answer [aria-label="复制回答"]')
      .waitFor({ state: 'attached', timeout: 210000 })
    report.totalMs = elapsed()
    const item = await api.item(task)
    assert.equal(item.turns.length, 1)
    const turn = item.turns[0]
    report.answer = turn.reply
    report.steps = turn.steps.map((s) => ({ name: s.name, status: s.status }))
    report.usage = turn.usage
    report.status = turn.status
    report.error = turn.error
    report.required = turn.required
    report.verified = turn.verified
    report.observedRetry = await owner.evaluate(() => window.cwObservedRetry)
    await phone.locator('.answer [aria-label="复制回答"]').waitFor()
    await shot(owner, 'result-desktop')
    await shot(phone, 'result-mobile')
    assert.equal(turn.model, local.id)
    assert.equal(turn.status, 'done', turn.error)
    assert.equal(turn.previousCorrections?.[0]?.state, 'applied')
    assert.equal(turn.correction?.state, 'applied')
    const old = turn.previousCorrections[0].files[0],
      current = turn.correction.files[0]
    const net = async (id) =>
      summarize(parseTable('orders.csv', await api.download(id)), '华东').rows.reduce(
        (s, r) => s + r.net,
        0,
      )
    report.oldNet = await net(old)
    report.currentNet = await net(current)
    assert.equal(report.oldNet, 102468)
    assert.equal(report.currentNet, 2350)
    // A model may supply another formula sheet alongside the requested net report.
    // Every workbook needs its own matching bytes, revision, source and receipt.
    const books = item.artifacts.filter((a) => matches('workbook', a))
    assert.equal(books.filter((a) => a.kind === 'workbook').length, 1, '期望一份可复算的净额明细')
    if (both) assert.equal(books.length, 2, '需要净额明细及分类统计两份原件')
    const receipts = verifiedFiles(turn)
    if (explicit) {
      assert.equal(turn.required, 'workbook')
      assert.equal(turn.correction.required, 'workbook')
    }
    if (explicit || receipts.length) {
      assert.equal(receipts.length, books.length)
      assert.equal(await phone.locator('.answer .verified-file').count(), books.length)
    }
    report.files = []
    for (const book of books) {
      const edition = book.editions.findLast((e) => editionOf(e, turn))
      assert.ok(edition, '不得使用补充要求之前的结果')
      assert.equal(book.derivedFrom?.resource.id, current)
      const ref = edition.resource
      const bytes = await api.download(ref.id)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), ref.hash)
      if (explicit || receipts.length) {
        const record = receipts.find((f) => f.resourceId === ref.id && f.version === edition.version)
        assert.equal(record?.hash, ref.hash)
        await phone
          .locator('.answer .verified-file')
          .filter({ hasText: ref.hash.slice(0, 10) })
          .first()
          .waitFor()
      }
      const file =
        book.kind === 'workbook' ? 'result.xlsx' : 'analysis-' + ref.hash.slice(0, 10) + '.xlsx'
      writeFileSync(join(out, file), bytes)
      const sheet = readWorkbook(bytes)
      const hash = book.derivedFrom.resource.hash.slice(0, 10)
      if (book.kind === 'workbook') {
        assert.deepEqual(edition.report, { net: 2350, rows: 4, gross: 2950, refund: 600 })
        assert.deepEqual(sheet[8].slice(3), ['2950', '600', '2350'])
        assert.deepEqual(sheet[12], ['服务', '850', '1150', '300', '2'])
        report.source = sheet[1][0]
        report.F9 = sheet[8]?.[5]
        assert.ok(report.source.includes(hash))
        assert.equal(report.F9, '2350')
      } else {
        assert.ok(sheet.some((row) => row[0]?.includes(hash)))
        if (both) {
          for (const [label, net] of [
            ['软件', '1500'],
            ['服务', '850'],
            ['全部记录', '2350'],
          ]) {
            assert.ok(
              sheet.some((row) => row[0] === label && row.includes(net)),
              '分组工作簿需要 ' + label + ' 净额 ' + net,
            )
          }
        }
        assert.deepEqual(
          readWorkbook(bytes, 'Data')
            .slice(1)
            .map((row) => Number(row[0]))
            .sort((a, b) => a - b),
          [2, 3, 5, 6],
        )
      }
      report.files.push({
        file,
        name: ref.name,
        version: edition.version,
        hash: ref.hash,
        source: book.derivedFrom.resource.hash,
      })
    }
    assert.match(turn.reply.replaceAll(',', ''), /2350/)
    assert.equal((await api.materials(task)).length, 0)
  },
)
