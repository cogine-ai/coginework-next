import { chatService, connection } from '../test/fixtures/chat-service.ts'
import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect, button, capture, fits } from './fixtures.ts'
import { readWorkbook } from '../src/host/files/tables.ts'

const picker = (p: Page) => p.locator('.language-select select')
const lang = (p: Page, value: string) => expect(p.locator('html')).toHaveAttribute('lang', value)

test('system changes update an open workspace, explicit choices persist and sync without dropping a draft', async ({
  desk: p,
  context,
  space,
}) => {
  await lang(p, 'zh-CN')
  await capture(p, 'home-zh')
  const draft = '设置 · 新建任务 · {0} · $&\nKeep the words as written.'
  await p.getByLabel('工作要求').fill(draft)
  const other = await context.newPage()
  await other.goto(space.host.url)
  await button(other, '设置').click()
  const simulate = (locale: string) =>
    p.evaluate((locale) => {
      Object.defineProperty(navigator, 'language', { configurable: true, value: locale })
      window.dispatchEvent(new Event('languagechange'))
    }, locale)
  await simulate('zh-Hant-TW')
  await button(p, '设置').click()
  await expect(picker(p)).toHaveValue('auto')
  await simulate('fr-CA')
  await lang(p, 'en')
  await expect(p.getByRole('dialog', { name: 'Settings' })).toBeVisible()
  await expect(picker(p)).toHaveValue('auto')
  await lang(other, 'zh-CN')
  await picker(p).selectOption('en')
  await lang(other, 'en')
  await expect(picker(other)).toHaveValue('en')
  await simulate('zh-HK')
  await lang(p, 'en')
  await capture(p, 'settings-en')
  await button(p, 'Close').click()
  await expect(p.getByLabel('Instructions', { exact: true })).toHaveValue(draft)
  await other.close()
  await p.reload()
  await lang(p, 'en')
  await expect(p.getByLabel('Instructions', { exact: true })).toHaveValue(draft)
  await button(p, 'Settings').click()
  await picker(p).selectOption('auto')
  await lang(p, 'zh-CN')
  await button(p, '关闭').click()
  await expect(p.getByLabel('工作要求')).toHaveValue(draft)
  expect(await p.evaluate(() => localStorage.getItem('cw.language'))).toBeNull()
})

test('a phone chooses a different language before pairing and keeps the invitation and device name', async ({
  desk,
  browser,
  space,
}) => {
  const phone = await browser.newPage({
    locale: 'de-DE',
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    const invite = await space.api.manage({ kind: 'invite', access: 'control' })
    if (!('url' in invite)) throw Error('Invitation missing')
    await phone.goto(invite.url)
    await lang(phone, 'en')
    await phone.getByLabel('Device name').fill('新建任务')
    const code = await phone.getByLabel('Invitation code').inputValue()
    expect(code.length).toBeGreaterThan(0)
    await phone.getByLabel('Invitation code').fill('EXPIRED-CODE')
    await button(phone, 'Request access').click()
    await expect(phone.getByRole('alert')).toContainText('Scan a new code')
    await phone.getByLabel('Invitation code').fill(code)
    await picker(phone).selectOption('zh-CN')
    await expect(phone.getByRole('alert')).toContainText('请重新扫码')
    await expect(phone.getByLabel('设备名称')).toHaveValue('新建任务')
    await expect(phone.getByLabel('邀请码')).toHaveValue(code)
    await picker(phone).selectOption('en')
    await button(phone, 'Request access').click()
    await expect(phone.locator('.verification')).toBeVisible()
    await expect(phone.getByText(/allow “新建任务” to connect/)).toBeVisible()
    const pending = (await space.api.connections()).devices.find((d) => d.state === 'pending')!
    expect(pending.label).toBe('新建任务')
    await space.api.manage({ kind: 'approve', deviceId: pending.id, access: 'control' })
    await expect(button(phone, 'Show navigation')).toBeVisible()
    await lang(desk, 'zh-CN')
    await lang(phone, 'en')
    await capture(phone, 'phone-en')
    await fits(phone)
    await button(phone, 'Show navigation').click()
    await button(phone, 'Settings').click()
    await expect(picker(phone)).toHaveValue('en')
    await expect(phone.getByRole('dialog')).toContainText('This device · 新建任务')
    await fits(phone)
    await picker(phone).selectOption('zh-CN')
    await phone.reload()
    await expect(button(phone, '展开导航')).toBeVisible()
    await lang(phone, 'zh-CN')
    await lang(desk, 'zh-CN')
  } finally {
    await phone.close()
  }
})

test.describe('English workspace', () => {
  test.use({ locale: 'en-US' })
  test('an immediate selection after command completion survives the next frame', async ({
    page: p,
    space,
  }) => {
    await p.goto(space.host.url)
    const input = p.getByLabel('Instructions', { exact: true })
    await input.click()
    await input.fill('/not')
    await expect(p.getByText('/note', { exact: true })).toBeVisible()
    // Select the new value as soon as the menu closes. A delayed caret reset
    // can otherwise undo Select All before the next keystroke arrives.
    await input.evaluate((element) => {
      const field = element as HTMLTextAreaElement
      const observer = new MutationObserver(() => {
        if (field.hasAttribute('aria-controls')) return
        observer.disconnect()
        field.select()
      })
      observer.observe(field, { attributes: true, attributeFilter: ['aria-controls'] })
    })
    await input.press('Enter')
    await expect(input).toHaveValue('/note ')
    const selection = await input.evaluate(async (element) => {
      await new Promise(requestAnimationFrame)
      const field = element as HTMLTextAreaElement
      return field.value.slice(field.selectionStart, field.selectionEnd)
    })
    expect(selection).toBe('/note ')
    await input.press('Backspace')
    await expect(input).toHaveValue('')
    await expect(p.locator('.example.note')).toBeVisible()
  })

  test('launch, command completion, example and history are localized without translating user text', async ({
    page: p,
    space,
  }) => {
    await p.goto(space.host.url)
    await expect(button(p, 'New task')).toBeVisible()
    await lang(p, 'en')
    await expect(p.getByText('Local tools', { exact: true })).toBeVisible()
    await expect(p.locator('body')).not.toContainText(/\p{Script=Han}/u)
    await capture(p, 'home-en')
    await fits(p)
    const input = p.getByLabel('Instructions', { exact: true })
    await input.fill('/not')
    await expect(p.getByText('/note', { exact: true })).toBeVisible()
    await input.press('Enter')
    await expect(input).toHaveValue('/note ')
    await input.fill('')
    await p.locator('.example.note').click()
    await expect(input).toHaveValue(/^\/note Weekly project update/)
    await input.fill('/note 设置\n新建任务 {0} $&')
    await button(p, 'Send').click()
    await expect(p.locator('.answer')).toContainText('Saved “设置.md”')
    await expect(p.locator('.nav-task').first()).toContainText('设置')
    await p.locator('.result-file').click()
    await expect(p.locator('.doc-scroll')).toContainText('新建任务 {0} $&')
    await fits(p)
    await button(p, 'Settings').click()
    await picker(p).selectOption('zh-CN')
    await button(p, '关闭').click()
    await expect(p.locator('.doc-scroll')).toContainText('新建任务 {0} $&')
    await expect(p.locator('.human')).toContainText('/note 设置')
    await expect(p.locator('.task-title')).toHaveText('设置')
    expect((await space.api.home()).tasks).toHaveLength(1)
  })

  test('the English table example delivers a workbook that stays editable after a language change', async ({
    page: p,
    space,
  }) => {
    await p.goto(space.host.url)
    await p.locator('.example.table').click()
    await expect(p.getByLabel('Instructions', { exact: true })).toHaveValue('/report East')
    await button(p, 'Send').click()
    await expect(p.locator('.answer')).toContainText('2,350.00')
    await p.locator('.result-file').click()
    await expect(p.locator('.sheet')).toContainText('Software')
    await button(p, 'Edit A102 Refund E6').click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel('Refund', { exact: true }).fill('50')
    await expect(dialog).toContainText('¥800.00')
    await capture(p, 'orders-en')
    await button(dialog, 'Save and recalculate').click()
    await expect(p.getByLabel('Choose output version')).toHaveValue('2')
    await expect(p.locator('.doc-scroll .money-note')).toContainText('Total ¥2,300.00')
    await fits(p)
    await button(p, 'Settings').click()
    await picker(p).selectOption('zh-CN')
    await button(p, '关闭').click()
    await button(p, '修改 A102 退款 E6').click()
    await dialog.getByLabel('退款', { exact: true }).fill('60')
    await button(dialog, '保存并复算').click()
    await expect(p.getByLabel('选择成果版本')).toHaveValue('3')
    const [download] = await Promise.all([p.waitForEvent('download'), p.getByLabel('下载原件').click()])
    const data = readWorkbook(readFileSync(await download.path()))
    expect(data[3]).toEqual(['Order ID', 'Region', 'Category', 'Gross', 'Refund', 'Net'])
    expect(data[5]).toEqual(['A102', 'East', 'Services', '850', '60', '790'])
    expect(data[8]?.[5]).toBe('2290')
  })
})

async function sendEnglish(p: Page, text: string) {
  const input = p.getByLabel('Instructions', { exact: true })
  await input.fill(text)
  await expect(input).toHaveValue(text)
  await button(p, 'Send').click()
}

test.describe('Localized tools', () => {
  test.use({ locale: 'en-US' })

  test('group summaries localize the generated workbook while keeping the source columns intact', async ({
    page: p,
    space,
  }) => {
    await p.goto(space.host.url)
    await p.getByLabel('Add files', { exact: true }).setInputFiles({
      name: 'hours.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Team,工时\nEast,2\nWest,3\nEast,4\n'),
    })
    await p.locator('.chip .file-link').click()
    await button(p, 'Group and summarize').click()
    const dialog = p.getByRole('dialog')
    await dialog.getByLabel('First group').selectOption('Team')
    await button(dialog, 'Add metric').click()
    await dialog.getByLabel('Metric column 1').selectOption('工时')
    await button(dialog, 'Create Excel file').click()
    await expect(p.locator('.result-file')).toContainText('hours · Summary.xlsx')
    await expect(p.locator('.answer')).toContainText('Included 3 of 3 rows.')
    await expect(p.locator('.answer')).toContainText('Sum(工时)')
    await expect(p.locator('.human')).toContainText('Group by Team')
    await p.locator('.result-file').click()
    await expect(p.locator('.sheet')).toContainText('All records')
    await expect(p.locator('.sheet')).toContainText('Sum(工时)')
  })

  test('offline settings and the local reader show English controls and preserve the file text', async ({
    page: p,
    space,
  }) => {
    await p.goto(space.host.url)
    await button(p, 'Settings').click()
    const dialog = p.getByRole('dialog')
    await dialog.getByText('Model providers', { exact: false }).first().click()
    await expect(dialog).toContainText('Model providers are disabled while this host is offline.')
    await p.reload()
    await p
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'news.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('hello world'),
      })
    await expect(p.locator('.attachments .file-link')).toHaveCount(1)
    await sendEnglish(p, '/read')
    const reply = p.locator('.answer').first()
    await expect(reply).toContainText('11 characters')
    await expect(reply).toContainText('hello world')
    await expect(reply).not.toContainText(/\p{Script=Han}/u)
  })

  test('local help and validation follow the reader’s language without another run', async ({
    page: p,
    space,
  }) => {
    await p.goto(space.host.url)
    await sendEnglish(p, 'Show me what I can do')
    const help = p.locator('.answer').first()
    await expect(help).toContainText('/report East')
    await expect(help).toContainText('/poster Title')
    await sendEnglish(p, '/poster')
    await expect(p.locator('.error').last()).toContainText('Enter a title after /poster.')
    await button(p, 'Settings').click()
    await picker(p).selectOption('zh-CN')
    await button(p, '关闭').click()
    await expect(p.locator('.error').last()).toContainText('请在 /海报 后输入标题')
    await expect(help).toContainText('/表格 华东')
    await expect(p.locator('.human').last()).toContainText('/poster')
    expect((await space.api.home()).tasks).toHaveLength(1)
  })

  test('a live Word document retains unsaved text while a second tab switches languages', async ({
    page: p,
    context,
    space,
  }) => {
    await p.goto(space.host.url)
    await sendEnglish(p, '/note Project update\nKeep this paragraph.')
    await p.locator('.result-file').click()
    await button(p, 'Create Word file').click()
    await expect(p.locator('.doc-scroll')).toContainText('Keep this paragraph.')
    await button(p, 'Edit layout').click()
    await expect(button(p, 'Save new version')).toBeEnabled({ timeout: 18000 })
    const editor = p.frameLocator('.office-body iframe')
    const html = editor.locator('html')
    await expect(html).toHaveAttribute('lang', 'en')
    const canvas = editor.locator('canvas[data-page-index="0"]').first()
    await canvas.click({ position: { x: 106, y: 115 } })
    await p.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End')
    await p.keyboard.insertText(' (reviewed)')
    await expect(p.locator('.office-mark')).toBeVisible()
    await capture(p, 'word-en')
    const other = await context.newPage()
    await other.goto(space.host.url)
    await button(other, 'Settings').click()
    await picker(other).selectOption('zh-CN')
    await lang(p, 'zh-CN')
    await expect(html).toHaveAttribute('lang', 'zh-CN')
    await expect(p.locator('.office-mark')).toBeVisible()
    await other.close()
    await p.bringToFront()
    await capture(p, 'word-zh')
    await button(p, '保存新版').click()
    await expect(p.getByLabel('选择成果版本')).toHaveValue('2')
    await expect(p.locator('.doc-scroll')).toContainText('Project update (reviewed)')
    await expect(p.locator('.doc-scroll')).toContainText('Keep this paragraph.')
  })
})

test.describe('Assistant decisions', () => {
  test.use({ locale: 'en-US', configurable: true })
  test('only host controls are translated and an English approval submits the same decision', async ({
    page: p,
    space,
  }) => {
    const name = '设置 {0} $&'
    const instructions = '新建任务'
    const provider = await chatService((_req, i) => {
      if (i === 0) return { tool: 'save_assistant', args: { name, instructions, revision: 0 } }
      if (i === 1) return { text: '助手已保存。' }
      if (i === 2)
        return {
          tool: 'ask_user',
          args: { question: '允许一次', fields: [{ prompt: '请选择', choices: ['拒绝', '允许一次'] }] },
        }
      return { text: '收到。' }
    })
    try {
      await space.api.changeModels(connection(provider.baseUrl))
      await p.goto(space.host.url)
      await sendEnglish(p, '创建一个新助手，名称为设置 {0} $&，工作说明为新建任务')
      const prompt = p.locator('.question').first()
      await expect(prompt).toContainText('Create assistant “' + name + '”?')
      await expect(prompt).toContainText('New instructions')
      await expect(prompt).toContainText(instructions)
      await button(p, 'Settings').click()
      await picker(p).selectOption('zh-CN')
      await button(p, '关闭').click()
      await expect(button(prompt, '允许一次')).toBeVisible()
      await expect(prompt).toContainText('创建助手「' + name + '」')
      await button(p, '设置').click()
      await picker(p).selectOption('en')
      await button(p, 'Close').click()
      await button(prompt, 'Allow once').click()
      await expect(p.locator('.answer')).toContainText('助手已保存。')
      expect((await space.api.home()).agents.find((a) => a.name === name)?.instructions).toBe(
        instructions,
      )
      await sendEnglish(p, '帮我选一项')
      const question = p.locator('.question').last()
      await expect(question.locator('strong').first()).toHaveText('允许一次')
      await expect(question).toContainText('拒绝')
      await expect(question).not.toContainText('Decline')
      await expect(button(question, 'Submit answer')).toBeVisible()
    } finally {
      await provider.close()
    }
  })
})
