import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browserName = process.env.CW_BROWSER === 'webkit' ? 'webkit' : 'chromium'
const executablePath =
  browserName === 'webkit'
    ? undefined
    : (process.env.CHROME_PATH ?? (process.platform === 'darwin' && existsSync(mac) ? mac : undefined))
export default defineConfig({
  testDir: 'e2e',
  timeout: 35_000,
  // Concurrent cold launches of the installed macOS Chrome can race its app clone.
  workers: executablePath === mac ? 1 : 2,
  retries: 0,
  expect: { timeout: 7000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    browserName,
    launchOptions: { executablePath },
    headless: true,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    actionTimeout: 8000,
  },
})
