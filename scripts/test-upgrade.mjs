// Optional cross-version check. Supply a trusted, matching CogineWork checkout and Python.
// No production configuration, network, real backup or upstream code is needed by the app.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { startHost } from '../dist/host/server.js'
import { Client } from '../dist/protocol/client.js'
import { envelope } from '../dist/protocol/envelope.js'

const [, , snapshot, interpreter, overlay] = process.argv
assert.ok(
  snapshot && interpreter,
  'npm run test:upgrade -- <old checkout> <venv python> [dependency overlay]',
)
const source = resolve(snapshot)
assert.ok(
  existsSync(join(source, 'tests/unit/app/chats/test_conversation_store.py')),
  'missing old conversation fixtures',
)
const evidence = resolve(process.env.CW_EVIDENCE || 'artifacts', 'upgrade')
const filename = (path) => fileURLToPath(new URL(path, import.meta.url))
const cwd = mkdtempSync(join(tmpdir(), 'cw-upgrade-'))
const home = join(cwd, 'home')
const env = {
  PATH: process.env.PATH,
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, USERPROFILE: home } : {}),
  HOME: home,
  LANG: 'en_US.UTF-8',
  TMPDIR: cwd,
  TEMP: cwd,
  TMP: cwd,
  CW_OFFLINE: '1',
}
function cli(root, ...args) {
  return JSON.parse(
    execFileSync(process.execPath, [filename('../dist/host/main.js'), '--home', root, ...args], {
      cwd,
      env,
      timeout: 30000,
      encoding: 'utf8',
    }),
  )
}
function exportLegacy() {
  mkdirSync(home)
  execFileSync(resolve(interpreter), ['-B', '-s', filename('./export-fixture.py')], {
    cwd,
    env: {
      ...env,
      CW_UPGRADE_LAB: cwd,
      CW_UPGRADE_SOURCE: source,
      PYTHONPATH: [join(source, 'src'), ...(overlay ? [resolve(overlay)] : [])].join(delimiter),
      COGINEWORK_WORKING_DIR: join(home, 'work'),
      COGINEWORK_SECRET_DIR: join(home, 'secrets'),
      COGINEWORK_BACKUP_DIR: join(home, 'archives'),
      COGINEWORK_SKIP_DOTENV: '1',
      PYTHONUTF8: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONNOUSERSITE: '1',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
    timeout: 90000,
  })
  const names = readdirSync(join(home, 'archives')).filter((n) => n.endsWith('.zip'))
  assert.equal(names.length, 1)
  return join(home, 'archives', names[0])
}
const branches = []
async function checkCopy(root, report, withMemory) {
  const host = await startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
  try {
    const client = new Client(host.url, host.secret)
    const index = await client.home()
    assert.equal(index.agents.filter((a) => a.name === '华东审阅员').length, 2)
    const send = (action) => client.dispatch(envelope(index, action))
    for (const [key, region] of [
      ['default', '虹桥'],
      ['analyst', '徐汇'],
    ]) {
      const id = (kind) => report.mapping.find((m) => m.agent === key && m.kind === kind).id
      const taskId = id('task')
      const agent = index.agents.find((a) => a.id === id('agent'))
      assert.equal(agent.instructions, region + '复核退单')
      assert.equal(agent.memory, withMemory ? '个人样例记忆' + region : '')
      assert.equal(!!agent.legacy.guideHash, withMemory)
      if (withMemory)
        assert.equal((await client.legacyGuide(agent.id)).text, '核对' + region + '，按门店分组。')
      else await assert.rejects(client.legacyGuide(agent.id))
      const item = await client.item(taskId)
      assert.equal(item.task.agentId, agent.id)
      assert.equal(item.task.pinned, true)
      assert.equal(item.turns.length, 1)
      const [turn] = item.turns
      assert.equal(turn.text, region + '请核对四月的退货清单')
      assert.equal(turn.reply, region + '复核结果合计 1190 元')
      assert.equal(item.artifacts.length, 1)
      const resource = item.artifacts[0].editions[0].resource
      assert.equal(resource.name, '四月 #100%.txt')
      const input = region + '合成输入 7732 订单'
      const read = async (id) => Buffer.from(await client.download(id)).toString()
      assert.equal(await read(turn.files[0]), input)
      assert.equal(await read(resource.id), region + '可交付结果 1190 元')
      if (withMemory) {
        const fork = (await send({ kind: 'task.branch', taskId, mode: 'fork' })).taskId
        const action = {
          kind: 'task.send',
          taskId: fork,
          text: '/阅读',
          files: turn.files,
          whenBusy: 'queue',
        }
        const request = envelope(index, action)
        const receipt = await client.dispatch(request)
        assert.equal((await client.dispatch(request)).turnId, receipt.turnId)
        for (let i = 0; i < 100; i++) {
          const next = await client.item(fork)
          const answer = next.turns.find((t) => t.id === receipt.turnId)
          if (answer.status === 'done') {
            assert.ok(answer.reply.includes(input))
            assert.equal(next.task.agentId, agent.id)
            assert.equal(next.turns.length, 2)
            assert.equal((await client.item(taskId)).turns.length, 1)
            assert.equal(
              await read(next.artifacts[0].editions[0].resource.id),
              region + '可交付结果 1190 元',
            )
            branches.push({
              agent: key,
              fromCheckpointOnly: key === 'default',
              readInput: true,
              preservedResult: true,
              turns: next.turns.length,
            })
            break
          }
          if (answer.error) throw new Error(answer.error)
          await wait(50)
        }
      }
    }
  } finally {
    await host.close()
  }
}
try {
  const zip = exportLegacy()
  const hash = createHash('sha256').update(readFileSync(zip)).digest('hex')
  const first = join(cwd, 'first'),
    plain = join(cwd, 'plain'),
    restored = join(cwd, 'restored')
  const args = ['import', zip, '--source', 'lab', '--space', 'personal']
  const preview = cli(first, ...args, '--with-memory')
  assert.equal(existsSync(first), false)
  const without = cli(plain, ...args, '--apply')
  const applied = cli(first, ...args, '--with-memory', '--apply')
  const repeated = cli(first, ...args, '--with-memory', '--apply')
  assert.equal(repeated.unchanged, 4)
  assert.equal(repeated.conflicts, 0)
  assert.deepEqual(applied.added, preview.added)
  for (const record of [applied, without]) {
    assert.deepEqual(record.notices, [])
    assert.equal(record.added.tasks, 2)
    assert.equal(record.added.turns, 2)
    assert.equal(record.added.partialTasks, 0)
    assert.equal(record.attachments.inputs, 2)
    assert.equal(record.attachments.outputs, 2)
    assert.equal(record.attachments.missing, 0)
  }
  assert.equal(createHash('sha256').update(readFileSync(zip)).digest('hex'), hash)
  // Remove both the exported ZIP and every source file. Verify through the public API on a different host.
  rmSync(home, { recursive: true })
  mkdirSync(home)
  const archive = join(cwd, 'portable')
  cli(first, 'backup', archive)
  rmSync(first, { recursive: true })
  cli(restored, 'restore', archive)
  rmSync(archive, { recursive: true })
  await checkCopy(plain, without, false)
  await checkCopy(restored, applied, true)
  assert.equal(branches.length, 2, 'both continued conversations must finish')
  const result = {
    node: process.version,
    archive: zip.split(/[\\/]/).pop(),
    sha256: hash,
    added: applied.added,
    attachments: applied.attachments,
    notices: applied.notices,
    unchanged: repeated.unchanged,
    verifiedWithoutMemory: true,
    restoredWithMemory: true,
    branches,
  }
  mkdirSync(evidence, { recursive: true })
  writeFileSync(join(evidence, 'result.json'), JSON.stringify(result, null, 2) + '\n')
  console.log(result)
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5 })
}
