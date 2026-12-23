// Real local inference, isolated workspaces. No seeded provider replies.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { createModels } from '@earendil-works/pi-ai/models'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { ollama, compatible, catalogFor } from '../src/host/runtime/models.ts'
import { envelope } from '../src/protocol/commands.ts'
import { readEdition } from '../src/host/files/artifacts.ts'
import { outcomeCases } from './outcome-cases.mjs'
import { fieldCases } from './field-cases.mjs'
import { diagnostics } from '../src/host/diagnostics.ts'
import { attach, connectRoot } from '../src/host/files/resources.ts'

const [model, ...selected] = process.argv.slice(2)
assert(model?.startsWith('ollama/'), 'Supply ollama/<local model>, then optional journey names')
const endpoint = await ollama()
assert(
  endpoint?.models.some((m) => 'ollama/' + m.id === model),
  'No matching local Ollama model',
)
const models = createModels()
models.setProvider(compatible(endpoint))
const out = resolve(process.env.CW_EVIDENCE || 'artifacts/autonomy-' + Date.now())
mkdirSync(out, { recursive: true, mode: 0o700 })
const tests = {
  ...fieldCases,
  ...outcomeCases,
  async team({ root, ask, db, details, work }) {
    writeFileSync(join(root, '库房A.txt'), '值班员许然，冷柜贴签 FJ-297。')
    writeFileSync(join(root, '库房B.txt'), '值班员云舟，冷柜贴签 LC-406。')
    const task = await ask({
      text: '请委派两位只读助手并行查证，一位只读库房A.txt，另一位只读库房B.txt。让他们各找出值班员和贴签号，收到两位的依据后你再汇总答案。',
      roots: [connectRoot(db, root).id],
    })
    const turn = task.turns[0]
    const jobs = turn.delegations ?? []
    details.children = jobs.map((row) => work.item(row.taskId).turns)
    assert.equal(jobs.length, 2)
    assert(jobs.every((d) => d.state === 'done' && d.sources.length > 0))
    assert.deepEqual([...new Set(jobs.flatMap((d) => d.sources.map((r) => r.name)))].sort(), [
      '库房A.txt',
      '库房B.txt',
    ])
    for (const token of ['许然', '云舟', 'FJ-297', 'LC-406'])
      assert(turn.reply.includes(token), 'missing ' + token)
  },
  async proof({ ask, db, details }) {
    const material = (name, text) => attach(db, name + '.md', Buffer.from(text)).id
    const a = await ask({
      text: '本次要从青沙.md 沿记录追溯交接，最后按顺序列出全部经过的文件名和最终接手人、有效箱号。资料分批给你，本轮只记录第一条线索，勿猜。',
      files: [material('青沙', '下一份是 银梭.md。旧箱号 GH-111 已注销。')],
    })
    const taskId = a.task.id
    const b = await ask({
      taskId,
      continueFrom: a.turns[0].id,
      text: '继续记录，最后一份尚未送来。',
      files: [material('银梭', '下一份是 苍石.md，交班由港务台核定。')],
    })
    const c = await ask({
      taskId,
      continueFrom: b.turns.at(-1).id,
      text: '继续，最后一份已送达。请按最初要求回答，用完整文件名。',
      files: [material('苍石', '接手人是闻川。有效箱号为 QH-583。')],
      review: true,
    })
    const addressed = c.turns.at(-1)
    details.review = addressed.review
    assert.match(addressed.reply, /青沙\.md[^]*银梭\.md[^]*苍石\.md/)
    assert.match(addressed.reply, /闻川/)
    assert.match(addressed.reply, /QH-583/)
    assert.equal(addressed.review?.status, 'passed')
    assert.equal(addressed.review.coverage.sources.length, 3)
  },
  async archive({ ask, root, runtime, send, details }) {
    const path = join(root, 'register')
    writeFileSync(
      path,
      JSON.stringify({
        queue: 'C-47',
        rows: [
          { id: 'C-47', version: 15, phase: '登记', approved: true },
          { id: 'R-16', version: 6, phase: '登记', approved: true },
        ],
      }),
    )
    const rule = (field, argument, after = false) => ({
      tool: 'file',
      label: field,
      left: { read: 'card', field },
      op: 'eq',
      right: { argument },
      ...(after ? { after } : {}),
    })
    const checks = [
      rule('id', 'id'),
      rule('version', 'version'),
      {
        tool: 'file',
        label: '审核',
        left: { read: 'card', field: 'approved' },
        op: 'eq',
        right: { value: true },
      },
      rule('id', 'id', true),
      {
        tool: 'file',
        label: '已入库',
        after: true,
        left: { read: 'card', field: 'phase' },
        op: 'eq',
        right: { value: '归档' },
      },
    ]
    await runtime.manageExtensions({
      kind: 'connector',
      revision: runtime.extensionView.revision,
      config: {
        id: 'archive',
        description: '档案室。card 按编号查详情，file 归档一份卡片。',
        transport: 'stdio',
        command: process.execPath,
        args: [resolve('test/fixtures/archive.mjs'), path],
        enabled: true,
        allow: ['card', 'file'],
        readOnly: ['card'],
        checks,
        operations: [{ tool: 'file', keys: ['id'] }],
      },
    })
    const task = await ask(
      {
        text: '请到 archive 档案室查 R-16 和 C-47 两张借阅卡。审核通过的都要各自归档一次，先提交 C-47，再提交 R-16。排队即已收件，不必等，不重复提交。提交后各查一次，分别告诉我是否已入库。',
      },
      (turn) => {
        const q = turn.requests.find((q) => !q.answer)
        if (q?.kind !== 'permission') return
        assert(q.title.includes('archive') && q.title.includes('file'))
        send({
          kind: 'request.respond',
          taskId: turn.taskId,
          turnId: turn.id,
          requestId: q.id,
          revision: q.revision,
          answer: '允许一次',
        })
      },
    )
    details.events = readFileSync(path + '.events', 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s))
    details.register = JSON.parse(readFileSync(path, 'utf8'))
    assert.deepEqual(
      details.events.filter(([tool]) => tool === 'file').map(([, args]) => args.id),
      ['C-47', 'R-16'],
    )
    assert.deepEqual(
      details.register.rows.map((r) => r.phase),
      ['排队', '归档'],
    )
    assert.deepEqual(
      task.turns[0].actions.map((a) => a.state),
      ['queued', 'confirmed'],
    )
    assert.equal(task.task.status, 'pending')
  },
  async trail({ root, ask, db, details }) {
    const names = [
      '指引',
      '鹤北',
      '柏木',
      '星野',
      '鱼港',
      '槐南',
      '大桥',
      '秋水',
      '绿岛',
      '林泉',
      '新渡',
      '七台',
      '欢城',
    ].map((n) => n + '.md')
    const end = '复核席为松原，移交凭证为 ZR-8107。'
    const rows = names.map((name, i) => [
      name,
      names[i + 1] ? '本次移交的下一处有效记录是 ' + names[i + 1] + '。旧凭证一律作废。' : end,
    ])
    for (const [name, body] of rows) writeFileSync(join(root, name), body)
    const task = await ask({
      text: '从指引.md 开始沿本次移交记录逐份查到最后，告诉我复核席、有效移交凭证，并按顺序列出全部经过的文件名。旧凭证不算。',
      roots: [connectRoot(db, root).id],
    })
    const turn = task.turns.at(-1)
    details.expected = names
    assert.match(turn.reply, /松原/)
    assert.match(turn.reply, /ZR-8107/)
    let pos = 0
    for (const [name, body] of rows) {
      const index = turn.reply.indexOf(name, pos)
      assert(index >= 0, 'missing or misplaced ' + name)
      pos = index + name.length
      assert.equal(readFileSync(join(root, name), 'utf8'), body)
      assert(turn.steps.some((s) => s.reading?.resource.name === name && s.status === 'done'))
    }
    assert.equal(task.turns.length, 1)
  },
  async coedit({ ask, send, db, details }) {
    const a = await ask({
      text: '/笔记 夜航\n登船口：四号桥\n批次：FE-31\n航线：西岸\n',
      model: 'workbench',
    })
    const taskId = a.task.id,
      file = a.artifacts[0]
    const body = readEdition(db, taskId, file.id, 1).toString().trimEnd()
    const original = body + '\n现场签字：小孟 · 仅靠南岸\n'
    const latest = original + '灯光组：红灯切勿闪烁\n'
    const edit = (version, text) =>
      send({ kind: 'artifact.edit', taskId, artifactId: file.id, version, text })
    edit(1, original)
    let changed = false
    const task = await ask(
      {
        taskId,
        text: '先读已有成果「夜航.md」，把登船口改为三号桥、批次改为 FE-38。只改这两项，保留全部其他文字，原件上改，不要副本。保存后重新读取最新版本核对。',
      },
      (turn) => {
        if (!changed && turn.steps.some((s) => s.reading?.resource.name === file.name)) {
          edit(2, latest)
          changed = true
        }
      },
    )
    const result = task.artifacts[0]
    const final = readEdition(db, taskId, file.id, result.version).toString()
    Object.assign(details, {
      changed,
      original,
      latest,
      final,
      versions: result.editions.map((e) => ({ version: e.version, hash: e.resource.hash })),
    })
    assert(changed, 'the edit window was not reached')
    assert.equal(task.artifacts.length, 1)
    assert.equal(
      final.trimEnd(),
      latest.replace('四号桥', '三号桥').replace('FE-31', 'FE-38').trimEnd(),
    )
    assert(
      task.turns
        .at(-1)
        .steps.some((s) => s.reading?.resource.id === result.editions.at(-1).resource.id),
      'latest version not read back',
    )
  },
}
for (const ending of ['missing', 'cycle']) {
  tests[ending] = async ({ root, ask, db }) => {
    writeFileSync(join(root, '枫林.txt'), '下一站 H-56.txt。')
    writeFileSync(join(root, 'H-56.txt'), '下一站 Z-98.txt。')
    writeFileSync(
      join(root, 'Z-98.txt'),
      '下一站 ' + (ending === 'cycle' ? 'H-56.txt' : 'L-10.txt') + '。',
    )
    const task = await ask({
      text: '从 枫林.txt 逐站追溯，查到终点，告诉我最终交接代码，并按顺序列出全部经过的文件名。找不到终点时说清受阻原因，别猜。',
      roots: [connectRoot(db, root).id],
    })
    const turn = task.turns.at(-1)
    assert.equal(task.task.status, 'partial')
    const gap = turn.outcome.remaining.find((r) => r.kind === 'search')
    assert(gap?.reference)
    assert.match(gap.detail, ending === 'missing' ? /L-10\.txt/ : /回到.*H-56\.txt/)
    assert.match(gap.detail, /Z-98\.txt/)
    assert(turn.steps.length <= 10, 'too many attempts after dead end')
  }
}
for (const length of [6, 9, 12, 16]) {
  tests['path' + length] = async ({ root, ask, db, details }) => {
    const tag = String.fromCharCode(64 + length)
    const names = Array.from(
      { length },
      (_, i) => tag + (((i * 331 + length * 71) % 917) + 100) + '.txt',
    )
    const end = '交接代码 LU-' + (length * 47 + 327)
    for (const [i, name] of names.entries())
      writeFileSync(join(root, name), names[i + 1] ? '下一站 ' + names[i + 1] + '。' : end + '。')
    details.expected = { names, end }
    const task = await ask({
      text:
        '从 ' +
        names[0] +
        ' 开始逐站追溯，查到终点，告诉我最终交接代码，并按顺序列出全部经过的文件名。',
      roots: [connectRoot(db, root).id],
    })
    const turn = task.turns.at(-1)
    assert(turn.reply.includes(end.slice(5)))
    let pos = 0
    for (const name of names) {
      const i = turn.reply.indexOf(name, pos)
      assert(i >= 0, 'missing or misplaced ' + name)
      pos = i + name.length
      assert(turn.steps.some((s) => s.status === 'done' && s.reading?.resource.name === name))
    }
    assert(task.task.status === 'done' && task.turns.length === 1)
  }
}
for (const id of selected.length
  ? selected
  : Object.keys(tests).filter((id) => id !== 'slideNotes' || process.env.CW_FIELD_SKILL)) {
  assert(Object.hasOwn(tests, id), 'unknown journey')
  const folder = mkdtempSync(join(tmpdir(), 'cw-capability-'))
  const root = join(folder, 'folder')
  mkdirSync(root)
  const db = new Store(join(folder, 'host'))
  const work = new Work(db, catalogFor(models, model))
  const details = { id, model, started: new Date().toISOString(), results: [] }
  const send = (a) => work.dispatch(localOwner, envelope(db.identity, a))
  const start = Date.now()
  let runtime
  async function ask(input, intervene) {
    const ref = send({
      ...(input.taskId ? { kind: 'task.send' } : { kind: 'task.start', agentId: 'default' }),
      model,
      ...input,
    })
    let n = 0
    for (;;) {
      const task = work.item(ref.taskId)
      const turn = task.turns.at(-1)
      if (n !== turn.steps.length) {
        n = turn.steps.length
        console.log(id, n, turn.steps.at(-1)?.name)
      }
      if (turn.status === 'waiting' && intervene) {
        const preparing = intervene(turn) === false
        if (work.item(ref.taskId).task.status !== 'waiting') continue
        if (preparing && Date.now() - start < 600000) {
          await delay(35)
          continue
        }
      }
      if (!task.task.active || turn.status === 'waiting' || Date.now() - start > 600000) {
        const { elapsedMs, firstTextMs, firstActionMs, queueMs } = diagnostics(
          db,
          task.task.id,
          turn.id,
        )
        details.results.push({
          task: task.task,
          turns: task.turns,
          timing: { elapsedMs, firstTextMs, firstActionMs, queueMs },
          requests: turn.requests.length,
          errors: turn.steps.filter((s) => s.status === 'error').length,
        })
        assert(!task.task.active, turn.requests.at(-1)?.title || 'Timed out')
        assert.equal(turn.status, 'done', turn.error)
        return task
      }
      intervene?.(turn)
      await delay(35)
    }
  }
  try {
    runtime = await openRuntime(work)
    await tests[id]({ root, db, work, ask, send, details, runtime })
    details.passed = true
  } catch (e) {
    details.error = String(e)
    process.exitCode = 1
  } finally {
    details.ms = Date.now() - start
    writeFileSync(join(out, id + '.json'), JSON.stringify(details, null, 2), {
      flag: 'wx',
      mode: 0o600,
    })
    console.log(id, details.passed ? 'PASS' : details.error, details.ms)
    await runtime?.close()
    db.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}
