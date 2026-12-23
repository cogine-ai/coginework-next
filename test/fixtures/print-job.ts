import { resolve } from 'node:path'
import { writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import type { Connector } from '../../src/protocol/extensions.ts'

export function printJob(file: string, mode = 'ready', id = 'PR-795') {
  const initial = { id, mode, edition: 4, ready: true, progress: '待印', online: mode !== 'offline' }
  const save = (changes: Partial<typeof initial>) =>
    writeFileSync(file, JSON.stringify({ ...initial, ...changes }))
  save({})
  const config: Connector = {
    id: 'pressroom',
    description: '印务室',
    enabled: true,
    transport: 'stdio',
    command: process.execPath,
    env: [],
    args: [resolve('test/fixtures/pressroom.mjs'), file],
    allow: ['sheet', 'release'],
    readOnly: ['sheet'],
    timeoutMs: 10000,
    receipts: [
      {
        tool: 'release',
        field: 'status',
        confirmed: ['completed'],
        queued: ['queued'],
        rejected: ['rejected'],
      },
    ],
    operations: [{ tool: 'release', keys: ['id'] }],
    checks: [
      {
        tool: 'release',
        label: '印单号',
        op: 'eq',
        left: { read: 'sheet', field: 'id' },
        right: { argument: 'id' },
      },
      {
        tool: 'release',
        label: '版次',
        op: 'eq',
        left: { read: 'sheet', field: 'edition' },
        right: { argument: 'edition' },
      },
      {
        tool: 'release',
        label: '制版通过',
        op: 'eq',
        left: { read: 'sheet', field: 'ready' },
        right: { value: true },
      },
      {
        tool: 'release',
        label: '待印',
        op: 'eq',
        left: { read: 'sheet', field: 'progress' },
        right: { value: '待印' },
      },
      {
        tool: 'release',
        label: '原印单',
        after: true,
        op: 'eq',
        left: { read: 'sheet', field: 'id' },
        right: { argument: 'id' },
      },
      {
        tool: 'release',
        label: '已下印',
        after: true,
        op: 'eq',
        left: { read: 'sheet', field: 'progress' },
        right: { value: '已下印' },
      },
    ],
  }
  return {
    config,
    id,
    save,
    hold() {
      writeFileSync(file + '.hold', '')
      return () => rmSync(file + '.hold', { force: true })
    },
    read: () => JSON.parse(readFileSync(file, 'utf8')) as typeof initial,
    events: () =>
      existsSync(file + '.events')
        ? readFileSync(file + '.events', 'utf8')
            .trim()
            .split('\n')
            .map(
              (line) =>
                JSON.parse(line) as {
                  name: string
                  args: { id: string; edition?: number }
                  when: number
                },
            )
        : [],
  }
}
