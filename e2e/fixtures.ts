import { sampleItem } from '../test/fixtures/public-item.ts'
import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope, type Action } from '../src/protocol/envelope.ts'

type Host = Awaited<ReturnType<typeof startHost>>
type Space = {
  root: string
  materials: string
  host: Host
  api: Client
  restart: () => Promise<Client>
  send: (a: Action) => ReturnType<Client['dispatch']>
}
export const test = base.extend<{ space: Space; desk: Page; configurable: boolean }>({
  configurable: [false, { option: true }],
  space: async ({ configurable }, use) => {
    // Exercise the actual distribution. Use a unique empty space for each browser.
    const main: typeof import('../src/host/server.ts') = await import(
      new URL('../dist/host/server.js', import.meta.url).href
    )
    const sandbox = mkdtempSync(join(tmpdir(), 'coginework-e2e-'))
    const root = join(sandbox, 'data')
    const materials = join(sandbox, 'materials')
    mkdirSync(materials)
    const publicReader = sampleItem()
    const modelEnv = configurable ? { CW_OLLAMA: '0' } : { CW_OFFLINE: '1' }
    let host: Host | undefined
    try {
      host = await main.startHost({
        publicReader,
        modelEnv,
        root,
        port: 0,
        remote: { address: 'http://127.0.0.1:0', port: 0 },
        name: '我的工作台',
      })
      const api = new Client(host.url, host.secret)
      const address = await api.home()
      const restart = async () => {
        const port = Number(new URL(host!.url).port)
        await host!.close()
        host = await main.startHost({
          publicReader,
          modelEnv,
          root,
          port,
          name: '我的工作台',
          interfaces: () => [{ name: 'Loopback', address: '127.0.0.1' }],
        })
        return new Client(host.url, host.secret)
      }
      await use({
        root,
        materials,
        host,
        api,
        restart,
        send: (a) => api.dispatch(envelope(address, a)),
      })
    } finally {
      await host?.close()
      rmSync(sandbox, { recursive: true, force: true })
    }
  },
  desk: async ({ page, space }, use) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text())
    })
    await page.goto(space.host.url)
    await expect(page.getByLabel('工作要求')).toBeVisible()
    await use(page)
    await page.close()
    expect(errors, 'renderer errors').toEqual([])
  },
})
export { expect }
export const button = (p: Page | Locator, name: string) => p.getByRole('button', { name, exact: true })
export const submit = async (p: Page, text: string) => {
  const field = p.getByLabel('工作要求')
  await field.click()
  await field.fill(text)
  await expect(field).toHaveValue(text)
  await button(p, '发送').click()
  await expect(p.locator('.human').last()).toContainText(text.split('\n')[0]!)
}
export async function capture(p: Page, name: string) {
  if (!process.env.CW_EVIDENCE) return
  const dir = join(process.env.CW_EVIDENCE, 'web')
  mkdirSync(dir, { recursive: true })
  await p.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' })
}
export async function fits(p: Page) {
  const offenders = await p
    .locator(
      '.shell,.workarea,.composer,.composer-tools,.bar,.inspector,.dialog-inner,.answer,.thread-scroll,.doc-scroll',
    )
    .evaluateAll((list) =>
      list
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth]),
    )
  expect(offenders).toEqual([])
}
