import { zipSync, strToU8 } from 'fflate'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fixture, backedChat } from './legacy.ts'

export function sampleBackup(from: string, extra: Record<string, Uint8Array> = {}) {
  fixture(from, 'north')
  backedChat(from, 'north')
  const files: Record<string, Uint8Array> = {
    'data/secrets/credentials.json': strToU8('dummy-secret-no-import'),
    'data/workspaces/north/models.json': strToU8('private-settings'),
    'data/config.json': strToU8('private-config'),
    'data/workspaces/north/skills/a/run.py': strToU8('# excluded'),
    'meta.json': strToU8('{}'),
    ...extra,
  }
  for (const path of readdirSync(from, { encoding: 'utf8', recursive: true })) {
    if (!statSync(join(from, path)).isFile()) continue
    files['data/' + path.replaceAll('\\', '/')] = readFileSync(join(from, path))
  }
  return zipSync(files, { level: 0 })
}
