import { pairedCheck } from './paired-check.mjs'
import { expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

await pairedCheck('live-page', async ({ owner, phone, api, connect, button, report, shot, out }) => {
  const prompt =
    '请做一份离线可用的单文件 鸟鸣.html 给野外调查员。页面有两个按钮，按钮文字分别是「林缘加一」「河湾加一」。两边从 0 独立累加，并显示总数，格式为「合计 0 次」。关掉再打开保留记录。手机上单手可用，请交付前实际点一下林缘加一，看到合计 1 次，再重开确认保留。'
  report.prompt = prompt
  const start = Date.now()
  await owner.getByLabel('工作要求').fill(prompt)
  await button(owner, '发送').click()
  await owner.locator('.human').first().waitFor()
  report.visibleMs = Date.now() - start
  const taskId = (await api.home()).tasks[0].id
  await owner.locator('.result-file').first().waitFor({ timeout: 420000 })
  report.artifactMs = Date.now() - start
  await expect
    .poll(async () => !(await api.item(taskId)).task.active, {
      timeout: 320000,
      intervals: [250, 1000, 1500],
    })
    .toBe(true)
  const item = await api.item(taskId)
  report.doneMs = Date.now() - start
  report.status = item.task.status
  report.steps = item.turns
    .at(-1)
    .steps.map((s) => ({ name: s.name, status: s.status, summary: s.summary.slice(0, 450) }))
  report.reply = item.turns.at(-1).reply
  const f = item.artifacts.find((a) => a.name === '鸟鸣.html')
  assert.ok(f)
  const latest = f.editions.at(-1)
  report.trial = latest.trial
  writeFileSync(join(out, 'page.html'), await api.download(latest.resource.id))
  const page = (p) => p.frameLocator('.page-host iframe')
  async function total(p, n) {
    await expect(page(p).locator('body')).toContainText(new RegExp('合计\\s*' + n + '\\s*次'))
  }
  async function open(p, n) {
    await p.locator('.result-file').filter({ hasText: f.name }).first().click()
    await total(p, n)
  }
  async function add(p, label, n) {
    const receipt = p.locator('.page-options')
    const previous = await receipt.getAttribute('data-saved-revision')
    // A live count can be part of the accessible name after the exact label.
    const action = page(p).getByRole('button', { name: new RegExp('^' + label + '(?:\\s*\\d+)?$') })
    await expect(action).toHaveCount(1)
    await action.click()
    await total(p, n)
    await expect
      .poll(async () => Number(await receipt.getAttribute('data-saved-revision')))
      .toBeGreaterThan(Number(previous))
    await expect(receipt).toContainText('已保存个人进度')
  }
  await connect('view', taskId)
  await open(owner, 0)
  // A test involving a different button may produce the very same total.
  // Check the control identity before our own clicks change any counters.
  const checkedLabel = latest.trial?.action?.target
  const expected = page(owner).getByRole('button', { name: /^林缘加一(?:\s*\d+)?$/ })
  report.triedRequestedControl =
    checkedLabel === '林缘加一' ||
    !!(
      checkedLabel &&
      (await expected.evaluate((el, target) => {
        if (el.innerText.trim() === target || el.getAttribute('aria-label') === target) return true
        try {
          const selector = Array.from(document.querySelectorAll(target)).filter(
            (node) => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden',
          )
          if (selector.length) return selector.length === 1 && selector[0] === el
          return el.id === target && document.getElementById(target) === el
        } catch {
          return false
        }
      }, checkedLabel))
    )
  await add(owner, '林缘加一', 1)
  await add(owner, '河湾加一', 2)
  await owner.reload()
  await open(owner, 2)
  await shot(owner, 'owner')
  await open(phone, 0)
  await add(phone, '河湾加一', 1)
  await phone.reload()
  await open(phone, 1)
  await shot(phone, 'phone')
  await total(owner, 2)
  report.observed = {
    owner: await page(owner).locator('body').innerText(),
    reader: await page(phone).locator('body').innerText(),
  }
  report.readersPassed = true
  assert.equal(latest.trial?.state, 'passed', '工作台未验证交互')
  assert.equal(latest.trial?.action?.reopen, true, '未对重开进行试用')
  assert.equal(report.triedRequestedControl, true, '试用没有覆盖指定的控件')
  assert.match(latest.trial.action.expect ?? '', /^合计\s*1\s*次$/, '没有核对指定的结果文字')
  assert.ok(!latest.trial.pending, '还有指定的试用没有完成')
  assert.equal(item.task.status, 'done')
})
