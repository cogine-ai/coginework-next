import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { check } from './errors.ts'

export function dataRoot(path?: string) {
  return resolve(path || process.env.CW_HOME || join(homedir(), '.coginework-next'))
}
export function loadEndpoint(root: string): { url: string; secret: string; pid: number } {
  const data = JSON.parse(readFileSync(join(root, 'endpoint.json'), 'utf8'))
  check(
    /^http:\/\/127\.0\.0\.1:\d+$/.test(data.url) && /^[a-f0-9]{64}$/.test(data.secret),
    'bad_endpoint',
    '主机地址已损坏，请重启主机',
  )
  return data
}
