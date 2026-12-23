import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8 } from 'fflate'
import { temp } from './helpers.ts'
import { sampleBackup } from './fixtures/backup.ts'
import { unpackArchive, importLegacy } from '../src/host/migration/archive.ts'
import { Store } from '../src/host/store.ts'

test('CogineWork archive uses the original layout, selectively extracts resources and imports once', async (t) => {
  const path = temp(t)
  const from = join(path, 'portable.zip'),
    root = join(path, 'host'),
    copy = join(path, 'staged')
  writeFileSync(from, sampleBackup(join(path, 'files')))
  await unpackArchive(from, copy)
  const names = readdirSync(copy, { encoding: 'utf8', recursive: true })
  assert.ok(
    !names.some((name) =>
      /run\.py|credentials|models\.json|MEMORY\.md|config\.json|meta\.json/.test(name),
    ),
  )
  const options = { from, root, space: 'old', source: 'desktop' }
  const report = await importLegacy(options)
  assert.equal(report.attachments.inputs, 1)
  assert.equal(report.attachments.outputs, 1)
  assert.equal(existsSync(root), false)
  const commit = await importLegacy({ ...options, apply: true })
  assert.deepEqual(report.mapping, commit.mapping)
  assert.equal((await importLegacy({ ...options, apply: true })).unchanged, commit.mapping.length)
  const db = new Store(root)
  try {
    assert.equal(db.list('artifacts').length, 1)
    assert.equal(db.list('resources').length, 2)
    assert.ok(db.list('agents').every((p) => !p.memory))
  } finally {
    db.close()
  }
})

test('ambiguous ZIP paths, malformed entries, traversal and damaged payloads fail before creating a target', async (t) => {
  const path = temp(t),
    source = join(path, 'test.zip'),
    old = join(path, 'old'),
    root = join(path, 'target')
  const run = () => importLegacy({ from: source, source: 'zip', space: 'test', root, apply: true })
  for (const name of ['data/workspaces/north/AGENT.json', 'data/workspaces/north/../../escape']) {
    writeFileSync(source, sampleBackup(old, { [name]: strToU8('extra') }))
    await assert.rejects(run, /备份|ZIP/)
  }
  const report = Buffer.from(sampleBackup(old))
  const offset = report.indexOf('杏子单价 78')
  assert.ok(offset > 0)
  report[offset] = 0
  writeFileSync(source, report)
  await assert.rejects(run, /校验/)
  writeFileSync(source, report.subarray(0, 80))
  await assert.rejects(run, /ZIP/)
  assert.equal(existsSync(root), false)
  assert.equal(existsSync(join(path, 'escape')), false)
})

test('live import rechecks ZIP, source and preflight against the current host and records the confirmation atomically', async (t) => {
  const { startHost } = await import('../src/host/server.ts')
  const { Client } = await import('../src/protocol/client.ts')
  const root = temp(t),
    old = temp(t)
  const first = new Blob([new Uint8Array(sampleBackup(old))])
  const second = new Blob([new Uint8Array(sampleBackup(old, { 'data/another': strToU8('other') }))])
  const config = { root, port: 0, modelEnv: { CW_OFFLINE: '1' } }
  let host = await startHost(config)
  t.after(() => host.close())
  let local = new Client(host.url, host.secret)
  const source = { source: 'mac', space: 'personal', withMemory: false }
  const before = await local.importBackup(first, source)
  assert.equal(before.mode, 'preview')
  assert.equal(before.attachments.inputs, 1)
  assert.equal((await local.home()).agents.length, 1)
  assert.equal(await local.importResult(before.ticket), null)
  await assert.rejects(local.importBackup(second, source, before.ticket), /重新预览/)
  await assert.rejects(
    local.importBackup(first, { ...source, withMemory: true }, before.ticket),
    /重新预览/,
  )
  const other = await local.importBackup(second, source)
  const [a, b] = await Promise.allSettled([
    local.importBackup(first, source, before.ticket),
    local.importBackup(first, source, before.ticket),
  ])
  assert.ok([a, b].some((x) => x.status === 'fulfilled'))
  const applied = await local.importResult(before.ticket)
  assert.equal(applied?.mode, 'applied')
  assert.equal(applied?.added.agents, 1)
  assert.equal((await local.home()).agents.length, 2)
  assert.equal((await local.item(applied!.firstTask!)).task.origin, 'import')
  await assert.rejects(local.importBackup(second, source, other.ticket), /重新预览/)
  assert.equal((await local.importBackup(first, source)).unchanged, 7)
  await host.close()
  host = await startHost(config)
  local = new Client(host.url, host.secret)
  assert.deepEqual(await local.importBackup(first, source, before.ticket), applied)
  assert.deepEqual(await local.importResult(before.ticket), applied)
  assert.equal((await local.home()).agents.length, 2)
})
