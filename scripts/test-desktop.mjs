import assert from 'node:assert/strict'
import { checkClients } from './check-clients.mjs'
import { checkStatic } from './check-static.mjs'
import {
  mkdtempSync,
  mkdirSync,
  existsSync,
  rmSync,
  writeFileSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { _electron as electron, expect as baseExpect } from '@playwright/test'
import { envelope } from '../dist/protocol/envelope.js'
import { Client } from '../dist/protocol/client.js'
import { loadEndpoint, startHost } from '../dist/host/server.js'
import { setTimeout as pause } from 'node:timers/promises'

const executablePath = process.argv[2] ? resolve(process.argv[2]) : undefined
const out = join(process.env.CW_EVIDENCE ?? 'artifacts', executablePath ? 'packaged' : 'desktop')
mkdirSync(out, { recursive: true })
const temp = mkdtempSync(join(tmpdir(), 'cw-desktop-'))
const space = join(temp, "项目 O'Hara")
let app, shared
const errors = []
// A translated x86 app on Apple silicon can spend tens of seconds translating
// on first launch. Only the opt-in compatibility run gets longer test deadlines.
const translated = process.env.CW_ROSETTA_TEST === '1'
if (translated) assert.ok(process.platform === 'darwin' && process.arch === 'arm64' && executablePath)
const expect = translated ? baseExpect.configure({ timeout: 30000 }) : baseExpect
const report = {
  platform: process.platform,
  arch: process.arch,
  packaged: !!executablePath,
  translated,
}
const checkpoint = (label) => console.log(new Date().toISOString(), label)
async function open() {
  checkpoint('launching desktop')
  const args = ['--use-mock-keychain', '--password-store=basic', ...(executablePath ? [] : ['.'])]
  const env = { ...process.env, CW_HOME: space, CW_TESTING: '1', CW_OFFLINE: '1' }
  for (const name of Object.keys(env))
    if (/^CW_(TELEGRAM|FEISHU|CONNECT|PORT)/.test(name) || name === 'ELECTRON_RUN_AS_NODE')
      delete env[name]
  app = await electron.launch({ executablePath, args, env, timeout: translated ? 90000 : 19000 })
  app.process().stderr.on('data', (data) => {
    if (/Desktop failed|Error:|uncaughtException/i.test(data))
      console.error(data.toString().slice(-700))
  })
  checkpoint('Electron ready')
  const page = await app.firstWindow({ timeout: translated ? 60000 : 16000 })
  page.setDefaultTimeout(translated ? 60000 : 10000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.locator('.composer').waitFor()
  const { language, preference } = await page.evaluate(() => window.cogine.language())
  if (!report.systemLanguage) {
    report.systemLanguage = await app.evaluate(
      ({ app }) => app.getPreferredSystemLanguages()[0] || app.getLocale(),
    )
    assert.equal(preference, 'auto')
    assert.equal(language, /^zh(?:[-_]|$)/i.test(report.systemLanguage) ? 'zh-CN' : 'en')
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    await page.locator('.nav-footer button').last().click()
    const toggle = page.locator('.language-select select')
    for (const [locale, label] of [
      ['en', 'Workspace'],
      ['zh-CN', '工作台'],
    ]) {
      await toggle.selectOption(locale)
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      const menus = await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu().items.map((item) => item.label),
      )
      assert.ok(menus.includes(label), JSON.stringify(menus))
    }
    await page.keyboard.press('Escape')
  } else {
    assert.equal(preference, 'zh-CN')
  }
  await page.getByLabel('工作要求').waitFor()
  await expect(page.locator('html')).toHaveAttribute('data-platform', process.platform)
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), !!executablePath)
  report.binaryArch = await app.evaluate(() => process.arch)
  if (translated) assert.equal(report.binaryArch, 'x64')
  checkpoint('composer ready')
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  return page
}
async function close() {
  if (!app) return
  const current = app
  checkpoint('closing desktop')
  await current.close()
  checkpoint('desktop closed')
  app = undefined
}
try {
  const start = performance.now()
  const page = await open()
  report.firstWindowMs = Math.round(performance.now() - start)
  const { pid, url, secret } = loadEndpoint(space)
  if (executablePath) report.initialAssets = await checkStatic(url)
  assert.notEqual(pid, app.process().pid)
  assert.equal(new URL(page.url()).origin, url)
  const cli = new Client(url, secret)
  assert.equal((await cli.home()).tasks.length, 0)
  // Only substitute the native chooser and file manager. Exercise actual preload, IPC and disk I/O.
  await app.evaluate(
    ({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    },
    join(await app.evaluate(({ app }) => app.getAppPath()), 'examples/materials'),
  )
  await page.getByLabel('工作目录', { exact: true }).click()
  await page.getByRole('button', { name: '选择文件夹' }).click()
  await page.getByLabel('浏览 materials').click()
  await page.getByRole('dialog').getByText('orders.csv').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.chip .file-link')).toContainText('materials / orders.csv')
  await page.getByLabel('工作要求').fill('/表格 华东')
  await expect(page.getByLabel('工作要求')).toHaveValue('/表格 华东')
  await page.getByLabel('发送', { exact: true }).click()
  await expect(page.locator('.human')).toContainText('/表格 华东')
  // Acceptance can precede execution. Read the durable result after delivery is visible.
  const taskId = (await cli.home()).tasks[0].id
  await expect(page.locator('.answer')).toContainText('2,350.00')
  const accepted = await cli.item(taskId)
  assert.equal(accepted.task.status, 'done')
  assert.ok(accepted.artifacts[0]?.editions[0])
  assert.equal(accepted.turns[0].text, '/表格 华东')
  assert.equal(accepted.turns[0].files.length, 1)
  await page.locator('.result-file').click()
  await expect(page.locator('.sheet')).toContainText('2350')
  await page.screenshot({ path: join(out, 'desktop.png'), animations: 'disabled' })
  const target = join(temp, 'delivery')
  mkdirSync(target)
  await app.evaluate(({ dialog, shell }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] })
    shell.showItemInFolder = (file) => {
      globalThis.selectedDelivery = file
    }
  }, target)
  await page.getByLabel('保存到工作目录', { exact: true }).click()
  await page.getByRole('button', { name: '选择文件夹' }).click()
  await expect(page.getByLabel('目标目录').locator('option:checked')).toHaveText(realpathSync(target))
  await page.getByLabel('文件名', { exact: true }).fill('shared.xlsx')
  await page.getByRole('button', { name: '保存副本' }).click()
  await expect(page.getByRole('dialog')).toContainText('已保存并核对')
  await page.getByRole('button', { name: '显示文件' }).click()
  const output = join(realpathSync(target), 'shared.xlsx')
  await expect.poll(() => app.evaluate(() => globalThis.selectedDelivery)).toBe(output)
  assert.deepEqual(
    readFileSync(output),
    Buffer.from(await cli.download(accepted.artifacts[0].editions[0].resource.id)),
  )
  report.publication = true
  checkpoint('sheet exported')
  await page.getByRole('button', { name: '完成', exact: true }).click()
  const { receipt } = await import('../test/fixtures/receipt.ts')
  const image = await cli.upload('card.png', receipt())
  const ocr = await cli.preview(image.id)
  assert.equal(ocr.kind, 'text')
  assert.match(ocr.text, /3718/)
  report.ocr = ocr.text
  checkpoint('OCR read')
  const { formFixture } = await import('../test/fixtures/form.ts')
  const form = await cli.upload('registration.pdf', formFixture())
  const pdf = await cli.pdfPage(form.id, 1)
  assert.match(pdf.image, /^data:image\/png;base64,/)
  assert.match(pdf.text, /Exhibitor registration/)
  assert.equal(pdf.fields[1]?.options[1].value, 'E')
  assert.equal(pdf.fields[1]?.options[1].label, 'East')
  report.form = { pages: pdf.total, fields: pdf.fields.length }
  // The packaged app must also carry the lazy editor, WASM, CJK fonts and native save path.
  const beforeEditor = performance.now()
  await page.getByRole('button', { name: '排版编辑', exact: true }).click()
  const copy = page.getByRole('button', { name: '另存副本', exact: true })
  await expect(copy).toBeEnabled({ timeout: translated ? 90000 : 25000 })
  const frame = page.frameLocator('.office-body iframe')
  await expect(frame.locator('body')).toContainText('E6, 0.00')
  report.openEditorMs = Math.round(performance.now() - beforeEditor)
  await page.locator('.office-body iframe').click({ position: { x: 557, y: 249 } })
  await page.keyboard.type('50')
  await page.keyboard.press('Enter')
  await expect(frame.locator('body')).toContainText('F6, 800.00')
  await page.screenshot({ path: join(out, 'office.png'), animations: 'disabled' })
  await copy.click()
  await expect(page.locator('.sheet tr').nth(8).locator('td').last()).toHaveText('2300')
  const result = await cli.item(accepted.task.id)
  const saved = result.artifacts.find((a) => a.kind === 'office')
  assert.equal(saved.derivedFrom.resource.id, accepted.artifacts[0].editions[0].resource.id)
  writeFileSync(join(out, 'edited.xlsx'), await cli.download(saved.editions[0].resource.id))
  report.nativeEdit = true
  checkpoint('edited workbook verified')
  const task = (await cli.home()).tasks[0]
  assert.equal(task.status, 'done')
  report.backendOwned = true
  await close()
  for (let n = 0; n < 100 && existsSync(join(space, 'endpoint.json')); n++) await pause(50)
  assert.ok(!existsSync(join(space, 'endpoint.json')), 'desktop-owned host failed to close')
  const warm = performance.now()
  const reopened = await open()
  report.reopenMs = Math.round(performance.now() - warm)
  assert.equal(loadEndpoint(space).url, url)
  await reopened.locator('.nav-task').first().click()
  await expect(reopened.locator('.answer').first()).toContainText('2,350.00')
  await reopened.locator('.result-file').first().click()
  await expect(reopened.locator('.sheet tr').nth(8).locator('td').last()).toHaveText('2350')
  assert.ok(
    (await new Client(url, loadEndpoint(space).secret).item(task.id)).artifacts.some(
      (a) => a.id === saved.id,
    ),
  )
  report.reopened = true
  checkpoint('two editions survived reopen')
  // Submit two real, fast follow-ups from a second client while hidden.
  // Replace only native display. Do not inject a script into an occluded tab.
  const other = new Client(url, loadEndpoint(space).secret)
  await reopened.getByRole('button', { name: '设置', exact: true }).click()
  await reopened.getByRole('checkbox', { name: '在后台时通知我工作结果和待答问题' }).check()
  await reopened.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click()
  const newDraft = reopened.getByRole('button', { name: '新建任务', exact: true })
  await newDraft.click()
  const draft = reopened.getByLabel('工作要求')
  await draft.fill('手机上还需要补一条备注')
  await app.evaluate(({ Notification, BrowserWindow }) => {
    Notification.isSupported = () => true
    Notification.prototype.show = function () {
      globalThis.cwTestNotice = this
    }
  })
  let notices = 0
  const clickNotice = async () => {
    checkpoint('background notification')
    await app.evaluate(({ BrowserWindow }) => {
      delete globalThis.cwTestNotice
      BrowserWindow.getAllWindows()[0].hide()
    })
    checkpoint('window hidden')
    const { turnId } = await other.dispatch(
      envelope(await other.home(), {
        kind: 'task.send',
        taskId: task.id,
        text: '/笔记 后台核对 ' + ++notices + '\nHL-182',
      }),
    )
    try {
      await expect
        .poll(() => app.evaluate(() => globalThis.cwTestNotice?.title), {
          timeout: translated ? 30000 : 10000,
        })
        .toBe('工作已完成')
      assert.equal((await other.item(task.id)).turns.find((t) => t.id === turnId)?.status, 'done')
      await app.evaluate(() => globalThis.cwTestNotice.emit('click'))
    } catch (error) {
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show())
      throw error
    }
    checkpoint('clicked notification')
  }
  await clickNotice()
  await expect(reopened).toHaveURL(new RegExp('#task=' + task.id + '$'))
  await expect(reopened.locator('.answer').first()).toContainText('2,350.00')
  await newDraft.click()
  await expect(draft).toHaveValue('手机上还需要补一条备注')
  await reopened.getByLabel('打开资料栏', { exact: true }).click()
  await clickNotice()
  const jump = reopened.getByRole('button', { name: '打开通知中的任务' })
  await expect(jump).toBeVisible()
  await expect(draft).toHaveValue('手机上还需要补一条备注')
  await expect(reopened.getByLabel('资料和成果', { exact: true })).toBeVisible()
  await jump.click()
  await expect(reopened.locator('.answer').first()).toContainText('2,350.00')
  report.noticesFromOtherClient = notices
  report.notificationNavigation = true
  checkpoint('notification targets verified')
  report.clients = await checkClients(reopened, space, loadEndpoint(space), !!executablePath, out)
  checkpoint('desktop clients verified')
  await close()
  shared = await startHost({
    root: space,
    port: 0,
    catalog: await (await import('../dist/host/runtime/models.js')).discoverModels({ CW_OFFLINE: '1' }),
  })
  const attached = await open()
  assert.equal(new URL(attached.url()).origin, shared.url)
  await close()
  const external = new Client(shared.url, shared.secret)
  const restored = (await external.home()).tasks
  assert.equal(restored.length, 2)
  assert.ok(restored.some((t) => t.id === task.id))
  report.existingHostSurvived = true
  assert.deepEqual(errors, [])
  writeFileSync(join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(report)
} catch (error) {
  console.error(error)
  if (app)
    await app
      .windows()[0]
      ?.screenshot({ path: join(out, 'failure.png'), timeout: 3500 })
      .catch(() => {})
  throw error
} finally {
  await close()
  await shared?.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
}
