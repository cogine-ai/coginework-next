import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { until } from './helpers.ts'
import { attach, readResource } from '../src/host/files/resources.ts'
import { envelope } from '../src/protocol/commands.ts'
import { inspectSkill, pinnedDocument } from '../src/host/extensions/skill-documents.ts'

const args = {
  path: 'scripts/project.mjs',
  args: ['inputs/片单.csv', '21:38', 'out/场次表.md'],
  inputs: ['片单.csv'],
  outputs: ['场次表.md'],
}
const csv = '片名,片长,休息\n岛屿来信,72,15\n双子,44,10\n旧友,39,18\n'
async function screening(t: TestContext, input = args, program?: string, apply = true) {
  const a = await agent(t, (_, i) =>
    i ? { text: '请核对排期。' } : { tool: 'run_skill', args: input },
  )
  const base = resolve('examples/skills/screening')
  const markdown = readFileSync(join(base, 'SKILL.md'), 'utf8')
  const { documents } = inspectSkill(base, markdown)
  const view = await a.runtime.manageExtensions({
    kind: 'skill',
    id: 'screening',
    markdown,
    revision: a.runtime.extensionView.revision,
    documents: documents.map(({ path }) => ({
      path,
      text:
        path === args.path && program
          ? program
          : pinnedDocument(resolve('examples/skills'), 'screening', documents, path),
    })),
  })
  const entry = view.entries.find((e) => e.id === 'screening')!
  const file = attach(a.db, '片单.csv', Buffer.from(csv))
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '放映夜 21:38 开始，请依据片单计算并做出排期。',
    skill: apply ? { id: entry.id, version: entry.version! } : undefined,
    files: [file.id],
  }).taskId!
  const item = () => a.work.item(taskId)
  const turn = await until(() => item().task.status !== 'running' && item().turns[0])
  const q = turn.requests[0]
  const choose = (answer: string) =>
    envelope(a.db.identity, {
      kind: 'request.respond',
      taskId,
      turnId: turn.id,
      requestId: q!.id,
      revision: q!.revision,
      answer,
    })
  return { ...a, taskId, turn, item, q, entry, choose }
}
test('explicit local skill approval runs one named program with a pinned input and receives an actual file', async (t) => {
  const a = await screening(t)
  const q = a.q
  assert.equal(a.turn.status, 'waiting', a.turn.error || a.turn.steps[0]?.summary)
  assert.equal(q?.kind, 'permission')
  assert.equal(q?.decision, undefined)
  assert.equal(q?.program?.path, args.path)
  assert.match(q!.detail, /片单\.csv/)
  assert.match(q!.detail, /场次表\.md/)
  assert.match(q!.detail, /21:38/)
  assert.equal(a.item().artifacts.length, 0)
  assert.throws(
    () =>
      a.work.dispatch(
        {
          access: 'control',
          origin: 'connect',
          subject: 'device-user',
          device: {
            id: 'user',
            label: '手机',
            approvals: [{ server: 'screening', tool: 'project', version: a.entry.version! }],
          },
        },
        a.choose('允许一次'),
      ),
    /主机/,
  )
  const cmd = a.choose('允许一次')
  const { localOwner } = await import('../src/host/store.ts')
  const receipt = a.work.dispatch(localOwner, cmd)
  assert.deepEqual(a.work.dispatch(localOwner, cmd), receipt)
  const turn = await a.result(a.taskId)
  assert.equal(turn.steps[0]?.status, 'done', JSON.stringify(turn.steps))
  assert.match(JSON.stringify(a.calls[1]?.messages), /次日 00:38/)
  assert.equal(a.item().task.status, 'done')
  assert.equal(a.item().artifacts.length, 1)
  const file = a.item().artifacts[0]!
  assert.equal(file.name, '场次表.md')
  assert.match(readResource(a.db, file.editions[0]!.resource).toString(), /旧友 \| 23:59 \| 次日 00:38/)
  await a.restart()
  assert.equal(a.item().artifacts.length, 1)
})
test('decline, a changed program and a request for an unlisted file cannot issue a program or create a result', async (t) => {
  for (const mode of ['decline', 'changed', 'unknown', 'unselected', 'input', 'path']) {
    const a = await screening(
      t,
      mode === 'unknown'
        ? { ...args, path: 'scripts/other.mjs' }
        : mode === 'input'
          ? { ...args, inputs: ['else.csv'] }
          : mode === 'path'
            ? { ...args, outputs: ['../escape.md'] }
            : args,
      undefined,
      mode !== 'unselected',
    )
    if (mode === 'decline' || mode === 'changed') {
      assert.ok(a.q)
      if (mode === 'changed')
        writeFileSync(join(a.db.root, 'skills', 'screening', args.path), 'throw Error("changed")')
      a.send({
        kind: 'request.respond',
        taskId: a.taskId,
        turnId: a.turn.id,
        requestId: a.q.id,
        revision: a.q.revision,
        answer: mode === 'decline' ? '拒绝' : '允许一次',
      })
      await a.result(a.taskId)
    } else assert.equal(a.q, undefined)
    assert.equal(a.item().artifacts.length, 0)
    if (mode === 'decline' || mode === 'changed') assert.equal(a.item().task.status, 'partial', mode)
    assert.equal(a.db.list('effects').filter((e) => e.name.startsWith('skill/')).length, 0)
  }
})

test('a program error or missing output is not confused with a successful delivery', async (t) => {
  const { receiptLabel } = await import('../src/protocol/outcome.ts')
  for (const program of ['throw Error("找不到规则文件")', 'console.log("完成")']) {
    const a = await screening(t, args, program)
    assert.ok(a.q)
    a.send({
      kind: 'request.respond',
      taskId: a.taskId,
      turnId: a.turn.id,
      requestId: a.q.id,
      revision: a.q.revision,
      answer: '允许一次',
    })
    const turn = await a.result(a.taskId)
    assert.equal(a.item().task.status, 'not_applied')
    assert.equal(a.item().artifacts.length, 0)
    assert.match(receiptLabel(turn.actions![0]!), /程序未成功/)
  }
})
test('Python helpers travel with a chosen skill and produce a real result, stopped jobs and oversized streams cannot be delivered', async (t) => {
  const { spawnSync } = await import('node:child_process')
  const { runProgram } = await import('../src/host/extensions/skill-runner.ts')
  const signal = new AbortController().signal
  const node = (text: string) => ({
    engine: 'node' as const,
    path: 'scripts/test.mjs',
    documents: [{ path: 'scripts/test.mjs', text }],
    args: [],
    inputs: [],
    outputs: [],
  })
  await assert.rejects(runProgram(node('setInterval(()=>{},500)'), signal, 100), /超时/)
  await assert.rejects(runProgram(node('process.stdout.write("x".repeat(650000))'), signal), /超过/)
  const stop = new AbortController()
  const pending = runProgram(node('setInterval(()=>{},1000)'), stop.signal)
  setTimeout(() => stop.abort(), 120)
  await assert.rejects(pending, /停止|aborted/)
  if (spawnSync(process.platform === 'win32' ? 'python.exe' : 'python3', ['--version']).status !== 0) {
    t.diagnostic('Python 3 unavailable')
    return
  }
  const plan = {
    engine: 'python' as const,
    path: 'scripts/add.py',
    documents: [
      {
        path: 'scripts/add.py',
        text: 'from units import total\nfrom pathlib import Path\nPath("out/value.txt").write_text(str(total(11,19)))',
      },
      { path: 'scripts/units.py', text: 'def total(x,y):\n return x+y' },
    ],
    args: [],
    inputs: [],
    outputs: ['value.txt'],
  }
  const result = await runProgram(plan, signal)
  assert.equal(Buffer.from(result.outputs[0]!.bytes).toString(), '30')
})
