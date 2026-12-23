import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp, until } from './helpers.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'
import { packBook, main, cell, line } from '../src/host/files/xlsx.ts'
import { evidence } from '../src/host/runtime/evidence.ts'
import { diagnostics } from '../src/host/diagnostics.ts'
import { digest } from '../src/host/store.ts'
import type { Request } from '../src/protocol/views.ts'

function run(name: string) {
  return {
    tool: 'run_skill',
    args: {
      path: 'scripts/sign.mjs',
      inputs: [name],
      outputs: ['batch.txt'],
      args: ['inputs/' + name, 'out/batch.txt'],
    },
  }
}
async function setup(t: TestContext, response: Parameters<typeof agent>[1]) {
  const a = await agent(t, response)
  const dir = temp(t),
    root = connectRoot(a.db, dir)
  const v = await a.runtime.manageExtensions({
    kind: 'skill',
    revision: a.runtime.extensionView.revision,
    id: 'stamp',
    markdown:
      '---\nname: 批次标识\ndescription: 为清单计算摘要\n---\n用 `scripts/sign.mjs` 依次传入清单和目标文件，返回 batch.txt。可运行 `scripts/inspect.mjs` 做预检。',
    documents: [
      {
        path: 'scripts/inspect.mjs',
        text: 'import fs from "node:fs";fs.writeFileSync("out/batch.txt","only a note")',
      },
      {
        path: 'scripts/sign.mjs',
        text: "import fs from 'node:fs'; import {createHash} from 'node:crypto'; const [src,out]=process.argv.slice(2); fs.writeFileSync(out,createHash('sha256').update(fs.readFileSync(src)).digest('hex'))",
      },
    ],
  })
  const skill = { id: 'stamp', version: v.entries.find((e) => e.id === 'stamp')!.version! }
  const start = (text: string, selected = true) => {
    const { taskId: id, turnId: ticket } = a.send({
      kind: 'task.start',
      agentId: 'default',
      roots: [root.id],
      text,
      skill: selected ? skill : undefined,
    })
    const taskId = id!,
      turnId = ticket!
    const item = () => a.work.item(taskId)
    const next = async () =>
      await until(
        () => item().turns[0]!.requests.find((q) => !q.answer),
        'pending selection or program',
      )
    const choose = (q: Request, answer: string) =>
      a.send({ kind: 'request.respond', taskId, turnId, requestId: q.id, revision: q.revision, answer })
    return { taskId, turnId, item, next, choose }
  }
  return { ...a, dir, start }
}
for (const name of ['parts.tsv', 'parts.csv', 'parts.xlsx'])
  test('whole workspace tables support actual program results and review · ' + name, async (t) => {
    const a = await setup(t, (_, i) =>
      i === 0
        ? { tool: 'read_material', args: { source: name } }
        : i === 1
          ? run(name)
          : { text: '请查收' },
    )
    const bytes = name.endsWith('.xlsx')
      ? Buffer.from(
          packBook([
            {
              name: 'Data',
              body:
                '<worksheet xmlns="' +
                main +
                '"><sheetData>' +
                line(1, cell('A1', '批号') + cell('B1', '件数')) +
                line(2, cell('A2', 'XY8') + cell('B2', 71)) +
                '</sheetData></worksheet>',
            },
          ]),
        )
      : Buffer.from('批号,件数\nXY8,71\n'.replaceAll(',', name.endsWith('.tsv') ? '\t' : ','))
    const path = join(a.dir, name)
    writeFileSync(path, bytes)
    const task = a.start('运行批次标识，使用 ' + name + '，取回 batch.txt')
    const q = await task.next()
    assert.equal(q.program?.inputs?.length, 1)
    assert.match(q.detail, new RegExp(digest(bytes).slice(0, 10)))
    const input = task.item().turns[0]!
    const read = input.steps[0]!.reading!
    assert.equal(read.point.range?.complete, true)
    assert.equal(evidence(a.db, input).coverage.sources[0]?.resourceId, read.resource.id)
    task.choose(q, '允许一次')
    writeFileSync(path, 'new version')
    const turn = await a.result(task.taskId)
    assert.equal(turn.outcome?.state, 'delivered', JSON.stringify(turn))
    const f = task.item().artifacts[0]!.editions[0]!
    assert.equal(f.programSignature, turn.actions![0]!.programSignature)
    assert.equal(f.inputs?.[0]?.policy, 'snapshot')
    assert.equal(readResource(a.db, f.resource).toString(), digest(bytes))
    assert.equal(evidence(a.db, turn).coverage.missing.length, 1)
  })

test('a second program cannot claim the same named deliverable even when the skill is correct', async (t) => {
  const a = await setup(t, (_, i) => {
    const req = run('bins.csv')
    if (i === 0) req.args.path = 'scripts/inspect.mjs'
    return i < 2 ? req : { text: '完成' }
  })
  const data = '编号\nM82\n'
  writeFileSync(join(a.dir, 'bins.csv'), data)
  const task = a.start('请运行 scripts/sign.mjs，输入 bins.csv，取回 batch.txt。')
  const q = await task.next()
  assert.equal(q.program?.path, 'scripts/sign.mjs')
  task.choose(q, '允许一次')
  const turn = await a.result(task.taskId)
  assert.match(turn.steps[0]!.summary, /指定的 scripts\/sign\.mjs/)
  assert.equal(turn.requests.length, 1)
  assert.equal(
    readResource(a.db, a.db.require('resources', turn.verified!.resourceId)).toString(),
    digest(Buffer.from(data)),
  )
})

test('a named program can be chosen before the first request, then approved separately with a mounted file', async (t) => {
  const a = await setup(t, (_, i) => (!i ? run('bins.csv') : { text: '已生成' }))
  writeFileSync(join(a.dir, 'bins.csv'), '编号\nC4\n')
  const task = a.start('运行批次标识，输入 bins.csv，取回 batch.txt', false)
  const first = await task.next()
  assert.ok(first.selection)
  assert.equal(a.calls.length, 0)
  await a.restart()
  task.choose(first, '选择并继续')
  const second = await task.next()
  assert.ok(second.program)
  assert.notEqual(first.id, second.id)
  assert.equal(task.item().artifacts.length, 0)
  task.choose(second, '允许一次')
  const turn = await a.result(task.taskId)
  const d = diagnostics(a.db, task.taskId, turn.id)
  assert.equal(d.decisions, 2)
  assert.ok(d.firstEvidenceMs !== undefined && d.firstEvidenceMs <= d.elapsedMs!)
  assert.doesNotMatch(JSON.stringify(d), /batch\.txt|bins\.csv/)
  assert.equal(turn.mounted?.[0]?.name, 'bins.csv')
  assert.equal(turn.verified?.name, 'batch.txt')
  assert.equal(turn.outcome?.state, 'delivered')
})

test('two identical program prerequisites are enough, a fabricated file cannot substitute', async (t) => {
  const a = await setup(t, (_, i) => (i < 3 ? run('gone.csv') : { text: '还没有原件。' }))
  const task = a.start('运行批次标识，输入 gone.csv，取回 batch.txt')
  const turn = await a.result(task.taskId)
  const trace = diagnostics(a.db, task.taskId, turn.id)
  assert.equal(trace.repeatedFailures, 1)
  assert.ok(trace.repeatedWaitMs! >= 0)
  assert.equal(trace.firstEvidenceMs, undefined)
  assert.equal(trace.decisions, 0)
  assert.doesNotMatch(JSON.stringify(trace), /gone\.csv/)
  assert.equal(turn.steps.length, 2, JSON.stringify(turn.steps))
  assert.equal(turn.requests.length, 0)
  assert.equal(turn.outcome?.state, 'partial')
  assert.match(JSON.stringify(a.calls.at(-1)?.messages), /失败两次/)
  assert.equal(a.calls.length, 3)
})

test('a new read releases the exact failed action and allows the intended program to run', async (t) => {
  const a = await setup(t, (_, i) =>
    i === 2
      ? { tool: 'read_material', args: { source: 'received.csv' } }
      : i <= 3
        ? run('received.csv')
        : { text: '已办' },
  )
  writeFileSync(join(a.dir, 'received.csv'), '批次\n3\n')
  const task = a.start('请运行程序为收到的清单生成 batch.txt')
  const q = await task.next()
  task.choose(q, '允许一次')
  const turn = await a.result(task.taskId)
  assert.equal(turn.steps[1]?.failure?.count, 2)
  assert.equal(turn.outcome?.state, 'delivered')
  assert.equal(turn.verified?.name, 'batch.txt')
})

test('program output is checked before returning even its first file, including valid quoted rows and UTF-8 JSON', async () => {
  const { runProgram } = await import('../src/host/extensions/skill-runner.ts')
  const run = (name: string, body: string) =>
    runProgram(
      {
        path: 'check.mjs',
        engine: 'node',
        args: [],
        inputs: [],
        documents: [
          {
            path: 'check.mjs',
            text:
              'import fs from "node:fs";for(const [file,body] of ' +
              JSON.stringify([
                ['data.csv', 'id,description\n12,"a,\nb"\n'],
                [name, body],
              ]) +
              ')fs.writeFileSync("out/"+file,body)',
          },
        ],
        outputs: ['data.csv', name],
      },
      new AbortController().signal,
    )
  for (const [name, body] of [
    ['empty.txt', ' \r\n'],
    ['info.json', '生成失败'],
    ['notes.tsv', 'v\tn\n5\t4\t3'],
    ['book.xlsx', '没有结果'],
    ['doc.pdf', 'skip'],
  ] as const)
    await assert.rejects(run(name, body), (e) => e instanceof Error && e.message.includes(name))
  const done = await run('info.json', '\uFEFF{"ok":true}')
  assert.deepEqual(
    done.outputs.map((f) => f.name),
    ['data.csv', 'info.json'],
  )
})

test('a handwritten output with the right name still lacks a program receipt', async (t) => {
  const a = await setup(t, (_, i) =>
    !i ? { tool: 'write_document', args: { name: 'batch.txt', body: '自拟' } } : { text: '好了' },
  )
  const task = a.start('运行批次标识，生成 batch.txt')
  const turn = await a.result(task.taskId)
  assert.equal(turn.verified, undefined)
  assert.equal(turn.outcome?.state, 'partial')
  assert.match(turn.outcome?.remaining[0]?.detail ?? '', /程序/)
})
