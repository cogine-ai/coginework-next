import { pairedCheck } from './paired-check.mjs'
import { question, receipts, verifyReading } from './receipt-sample.mjs'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

await pairedCheck(
  'live-reading',
  async ({ owner, phone, api, local, button, connect, shot, report, out }) => {
    const buffer = receipts()
    writeFileSync(join(out, 'receipts.csv'), buffer)
    await owner
      .getByLabel('添加文件', { exact: true })
      .setInputFiles({ name: '回款记录.csv', mimeType: 'text/csv', buffer })
    await owner.locator('.chip .file-link').waitFor()
    await owner.getByLabel('工作要求').fill(question)
    await owner.evaluate(() => {
      const events = {}
      const inspect = () => {
        if (events.start === undefined) return
        const elapsed = () => Math.round(performance.now() - events.start)
        if (document.querySelector('.human')) events.message ??= elapsed()
        const status = document.querySelector('.answer .doing')
        if (status) events.feedback ??= elapsed()
        if (document.querySelector('.sample-row')?.textContent.includes('78431'))
          events.sample ??= elapsed()
        if (document.querySelector('.model-progress')) events.modelProgress ??= elapsed()
        if (document.querySelector('.answer .step-row')) events.tool ??= elapsed()
        if (document.querySelector('.answer .live-text')) events.streamingText ??= elapsed()
        if (document.querySelector('.reading-links button')) events.link ??= elapsed()
        if (document.querySelector('.answer [aria-label="复制回答"]')) events.finished ??= elapsed()
      }
      document.addEventListener(
        'click',
        (e) => {
          if (e.target.closest('button[aria-label="发送"]')) events.start = performance.now()
        },
        true,
      )
      new MutationObserver(inspect).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
      })
      window.cwReport = events
    })
    await button(owner, '发送').click()
    await owner.waitForURL(/#task=/)
    const task = new URLSearchParams(new URL(owner.url()).hash.slice(1)).get('task')
    assert.ok(task)
    await connect('view', task)
    await phone.reload()
    await phone.locator('.human').waitFor()
    report.mobileResumeDuringRun = (await api.item(task)).task.active !== undefined
    if (report.mobileResumeDuringRun) {
      await shot(phone, 'waiting-mobile')
      await shot(owner, 'waiting-desktop')
      if (await phone.locator('.sample-row').isVisible()) {
        await phone.locator('.sample-row').click()
        const amount = phone.locator('tr[data-current] [data-cell="C4373"]')
        assert.equal(await amount.innerText(), '78431')
        report.verifiedWhileRunning = !!(await api.item(task)).task.active
        await shot(phone, 'original-while-waiting')
        await button(phone, '收起资料栏').click()
      }
    }
    await owner
      .locator('.answer [aria-label="复制回答"]')
      .waitFor({ state: 'attached', timeout: 210000 })
    const item = await api.item(task)
    assert.equal(item.turns.length, 1)
    const turn = item.turns[0]
    assert.equal(turn.model, local.id)
    report.uiMs = await owner.evaluate(() => {
      const { start, ...data } = window.cwReport
      return data
    })
    assert.ok(Number.isFinite(report.uiMs.feedback))
    report.steps = turn.steps.map((s) => ({ name: s.name, status: s.status, point: s.reading?.point }))
    report.answer = turn.reply
    const reading = verifyReading(turn, turn.files[0])
    report.matched = turn.sample?.fields
    assert.ok(report.uiMs.sample !== undefined && report.uiMs.sample <= report.uiMs.finished)
    assert.ok(reading.point.query, 'This check exercises a source search')
    for (const [p, suffix] of [
      [owner, 'desktop'],
      [phone, 'mobile'],
    ]) {
      const link = button(p, '定位原文 回款记录.csv · ' + reading.point.cell)
      await link.first().waitFor()
      if (p === phone) await shot(phone, 'response-mobile')
      await link.first().click()
      await p.locator('.sheet .selected-hit').waitFor()
      const active = p.locator('tr[data-current]')
      for (const [addr, value] of Object.entries({
        A4373: 'XQ-73H5',
        B4373: '湖滨组',
        C4373: '78431',
      })) {
        assert.equal(await active.locator('[data-cell="' + addr + '"]').innerText(), value)
      }
      await p.mouse.move(2, 2)
      await shot(p, 'source-' + suffix)
    }
  },
)
