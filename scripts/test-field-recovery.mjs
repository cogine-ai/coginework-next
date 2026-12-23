// Four separate processes on the same throwaway profile. The parent owns
// the service ledger. It never gives the assistant a ticket on resumption.
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { catalogFor, ollama, compatible } from '../src/host/runtime/models.ts'
import { printJob } from '../test/fixtures/print-job.ts'
import { envelope } from '../src/protocol/commands.ts'
import { diagnostics } from '../src/host/diagnostics.ts'

const [, , model, root, n] = process.argv
assert(model?.startsWith('ollama/'), 'Supply ollama/<local model>')
const out = resolve(process.env.CW_EVIDENCE ?? 'artifacts', 'process-recovery')
mkdirSync(out, { recursive: true, mode: 0o700 })
const read = (p) => JSON.parse(readFileSync(p, 'utf8'))
const save = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2), { flag: 'wx', mode: 0o600 })
if (!n) {
  const profile = mkdtempSync(join(tmpdir(), 'cw-process-recovery-'))
  try {
    for (const i of [1, 2, 3, 4]) {
      execFileSync(process.execPath, [fileURLToPath(import.meta.url), model, profile, String(i)], {
        stdio: 'inherit',
        timeout: 480000,
      })
    }
    const ledger = readFileSync(join(profile, 'sheet.events'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    save(join(out, 'ledger.json'), ledger)
    assert.deepEqual(
      ledger.map((row) => [row.name, row.args.id]),
      [
        ['sheet', 'QA-729'],
        ['sheet', 'QA-729'],
      ],
    )
    console.log('process-recovery PASS')
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
} else {
  const db = new Store(join(root, 'profile'))
  const models = createModels()
  const endpoint = await ollama()
  assert(endpoint)
  models.setProvider(compatible(endpoint))
  const work = new Work(db, catalogFor(models, model))
  const runtime = await openRuntime(work)
  const send = (action) => work.dispatch(localOwner, envelope(db.identity, action))
  const ledger = join(root, 'sheet')
  const start = Date.now()
  const actionFile = join(root, 'start.json')
  const stats = { phase: n, pid: process.pid, model }
  async function wait(fn) {
    while (!fn()) {
      assert(Date.now() - start < 450000, 'timeout')
      await delay(50)
    }
  }
  try {
    if (n === '1') {
      const sheet = printJob(ledger, 'offline', 'QA-729')
      await runtime.manageExtensions({
        kind: 'connector',
        config: sheet.config,
        revision: runtime.extensionView.revision,
      })
      save(
        actionFile,
        send({
          kind: 'task.start',
          agentId: 'default',
          text: '使用 pressroom 服务只查一次印单 QA-729 的制版和当前进度。服务离线就保留原单，等恢复再核实。严禁提交放行。',
          model,
        }),
      )
    }
    const { taskId } = read(actionFile)
    const item = () => work.item(taskId)
    const current = () => item().followUps?.[0]
    if (n === '2') {
      assert.equal(current()?.state, 'waiting')
      send({
        kind: 'task.send',
        taskId,
        text: '先插问一个无关问题。189 减 32 等于几？只说数字，不调用工具。',
        model,
      })
    }
    if (n === '3') {
      assert.equal(current()?.state, 'waiting')
      const row = read(ledger)
      writeFileSync(ledger, JSON.stringify({ ...row, online: true }))
      const { id, server, subject } = current()
      for (const version of [12, 10, 12])
        send({ kind: 'followup.event', id, taskId, server, subject, version, type: 'record.changed' })
      await wait(() => current()?.state === 'ready')
      const ready = current()
      send({ kind: 'followup.update', taskId, id, revision: ready.revision, operation: 'continue' })
    }
    await wait(() => !item().task.active || item().task.status === 'waiting')
    const { task, turns, followUps } = item()
    const turn = turns.at(-1)
    const { elapsedMs, firstActionMs, firstTextMs } = diagnostics(db, taskId, turn.id)
    Object.assign(stats, {
      status: task.status,
      remaining: task.outcome?.remaining,
      reply: turn.reply,
      steps: turn.steps.map((s) => [s.name, s.status]),
      timing: { elapsedMs, firstActionMs, firstTextMs },
      followUps,
    })
    assert.equal(turn.status, 'done')
    assert.equal(task.status, n === '1' || n === '2' ? 'partial' : 'done')
    if (n === '2') {
      assert.equal(turn.steps.length, 0)
      assert.match(turn.reply, /157/)
    }
    if (n === '3' || n === '4') {
      assert.match(turn.reply, /待印/)
      assert.equal(current().state, 'done')
      assert.equal(turns.length, 3)
    }
    console.log('phase', n, task.status, stats.steps.length, 'steps')
  } finally {
    save(join(out, 'phase-' + n + '.json'), stats)
    await runtime.close()
    db.close()
  }
}
