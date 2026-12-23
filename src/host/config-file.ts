import { writeFileSync, renameSync, rmSync } from 'node:fs'
import { key } from './store.ts'
export function saveConfig(file: string, state: unknown) {
  const tmp = file + '.' + key()
  try {
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx', flush: true })
    renameSync(tmp, file)
  } finally {
    rmSync(tmp, { force: true })
  }
}
