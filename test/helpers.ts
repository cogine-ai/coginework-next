import type { TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
export function temp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'cw-'))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}
export async function until<T>(
  fn: () => T | undefined | false | Promise<T | undefined | false>,
  label = 'condition',
  timeout = 6500,
): Promise<T> {
  const limit = Date.now() + timeout
  do {
    const result = await fn()
    if (result) return result
    await delay(10)
  } while (Date.now() < limit)
  throw Error('Timed out waiting for ' + label)
}
