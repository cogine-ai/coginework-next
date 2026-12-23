import test from 'node:test'
import assert from 'node:assert/strict'
import { readEdition } from '../src/host/files/artifacts.ts'
import { renderOffice, preview } from '../src/host/files/documents.ts'
import { envelope } from '../src/protocol/commands.ts'
import { localOwner } from '../src/host/store.ts'
import { stash, connectRoot } from '../src/host/files/resources.ts'
import { temp, until } from './helpers.ts'
import { agent } from './fixtures/agent.ts'

const name = '值守交接.md'
const initial = '# 机房\n温度：21\n备注：保留 21\n'
const signed = initial + '小周：请先联系值班员\n'
const newNote = '唐唐：不要调整风机\n'

test('an assistant updating a text edition cannot erase a note added between reading and saving', async (t) => {
  let taskId = '',
    artifactId = '',
    base = ''
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name, body: initial } }
    if (i === 2) return { tool: 'read_material', args: { source: base } }
    if (i === 3) {
      app.send({ kind: 'artifact.edit', taskId, artifactId, version: 2, text: signed + newNote })
      return {
        tool: 'write_document',
        args: { name, artifactId, version: 2, body: signed.replace('温度：21', '温度：23') },
      }
    }
    // A retry claiming to have seen the new version must never bypass conflict detection.
    if (i === 4 && app.work.item(taskId).artifacts[0]?.version === 3)
      return {
        tool: 'write_document',
        args: { name, artifactId, version: 3, body: signed.replace('温度：21', '温度：23') },
      }
    return { text: '已保存。' }
  })
  taskId = app.send({ kind: 'task.start', agentId: 'default', text: '保存值守交接记录' }).taskId!
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  app.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: signed })
  base = app.work.item(taskId).artifacts[0]!.editions[1]!.resource.id
  app.send({ kind: 'task.send', taskId, text: '把温度改成 23，其他内容不动' })
  const turn = await app.result(taskId)
  assert.equal(
    readEdition(app.db, taskId, artifactId, 4).toString(),
    '# 机房\n温度：23\n备注：保留 21\n小周：请先联系值班员\n唐唐：不要调整风机\n',
  )
  assert.equal(readEdition(app.db, taskId, artifactId, 3).toString(), signed + newNote)
  const latest = app.work.item(taskId).artifacts[0]!.editions.at(-1)!
  assert.match(
    app.calls.at(-1)!.messages.findLast((m) => m.role === 'tool')!.content,
    new RegExp(latest.resource.id),
  )
  assert.equal(turn.steps.filter((s) => s.name === 'write_document').length, 1)
  assert.match(turn.steps.at(-1)!.summary, /读取.*第 2 版.*合并.*第 3 版.*第 4 版/)
})

test('the named result stays readable in a workspace and a unique patch preserves a concurrent note', async (t) => {
  let taskId = '',
    artifactId = ''
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name, body: initial } }
    if (i === 2) return { tool: 'read_material', args: { source: name } }
    if (i === 3)
      return {
        tool: 'edit_document',
        args: { artifactId, version: 1, edits: [{ before: '21', after: '23' }] },
      }
    if (i === 4) {
      app.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: signed })
      return {
        tool: 'edit_document',
        args: {
          artifactId,
          version: 1,
          edits: [
            { before: '温度：21', after: '温度：23' },
            { before: '机房', after: '机房 A' },
          ],
        },
      }
    }
    if (i === 5) return { tool: 'read_material', args: { source: artifactId } }
    return { text: '已核对' }
  })
  const root = connectRoot(app.db, temp(t))
  taskId = app.send({ kind: 'task.start', roots: [root.id], agentId: 'default', text: '拟稿' }).taskId!
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  app.send({ kind: 'task.send', taskId, text: '调整名称和温度' })
  const turn = await app.result(taskId)
  assert.equal(turn.steps[0]?.status, 'done')
  assert.ok(app.calls[2]!.tools?.some((x) => x.function.name === 'edit_document'))
  assert.equal(turn.steps[1]?.status, 'error')
  assert.match(app.calls[4]!.messages.findLast((m) => m.role === 'tool')!.content, /唯一/)
  assert.equal(turn.steps[2]?.status, 'done')
  assert.match(turn.steps[2]!.summary, /读取.*第 1 版.*合并.*第 2 版.*第 3 版/)
  assert.equal(
    readEdition(app.db, taskId, artifactId, 3).toString(),
    '# 机房 A\n温度：23\n备注：保留 21\n小周：请先联系值班员\n',
  )
  assert.match(turn.steps[3]!.summary, /version=3/)
  assert.match(turn.steps[3]!.summary, /温度：23/)
})

test('overlapping edits wait for a decision and a separately requested copy leaves the current version intact', async (t) => {
  let taskId = '',
    artifactId = ''
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name, body: initial } }
    if (i === 2) return { tool: 'read_material', args: { source: artifactId } }
    if (i === 3) {
      app.send({
        kind: 'artifact.edit',
        taskId,
        artifactId,
        version: 1,
        text: signed.replace('温度：21', '温度：24'),
      })
      return {
        tool: 'edit_document',
        args: { artifactId, version: 1, edits: [{ before: '温度：21', after: '温度：23' }] },
      }
    }
    return { text: '已保留原稿。' }
  })
  taskId = app.send({ kind: 'task.start', agentId: 'default', text: '拟稿' }).taskId!
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  const { turnId } = app.send({ kind: 'task.send', taskId, text: '调整温度' })
  await until(() => app.work.item(taskId).task.status !== 'running')
  const q = app.work.item(taskId).turns.at(-1)!.requests.at(-1)
  assert.ok(q)
  assert.equal(q.kind, 'question')
  assert.match(q.detail, /温度：24/)
  assert.match(q.detail, /温度：23/)
  await app.restart()
  app.send({
    kind: 'request.respond',
    taskId,
    turnId: turnId!,
    revision: q.revision,
    requestId: q.id,
    answer: '另存建议副本',
  })
  await app.result(taskId)
  assert.equal(app.work.item(taskId).artifacts.length, 2)
  const current = app.work.item(taskId).artifacts.find((a) => a.id === artifactId)!
  assert.equal(current.version, 2)
  assert.match(readEdition(app.db, taskId, current.id, 2).toString(), /温度：24/)
  const copy = app.work.item(taskId).artifacts.find((a) => a.id !== artifactId)!
  assert.match(readEdition(app.db, taskId, copy.id, 1).toString(), /温度：23/)
  assert.equal(copy.derivedFrom?.version, 1)
})

test('a claimed version or same-name creation cannot bypass the actual read basis', async (t) => {
  let taskId = '',
    artifactId = ''
  const app = await agent(t, (_, i) => {
    if (!i) return { tool: 'write_document', args: { name, body: initial } }
    if (i === 2) return { tool: 'read_material', args: { source: artifactId } }
    if (i === 3) {
      app.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: signed })
      return { tool: 'write_document', args: { name, artifactId, version: 2, body: '过时正文' } }
    }
    if (i === 4) return { tool: 'write_document', args: { name, body: '过时正文' } }
    return { text: '已停止修改。' }
  })
  taskId = app.send({ kind: 'task.start', agentId: 'default', text: '拟稿' }).taskId!
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  app.send({ kind: 'task.send', taskId, text: '修订原文' })
  const turn = await app.result(taskId)
  assert.deepEqual(
    turn.steps.map((s) => s.status),
    ['done', 'error', 'error'],
  )
  assert.equal(app.work.item(taskId).artifacts.length, 1)
  assert.equal(readEdition(app.db, taskId, artifactId, 2).toString(), signed)
  assert.equal(turn.outcome?.state, 'partial')
  assert.equal(turn.outcome?.remaining[0]?.kind, 'edit')
})

test('two disjoint delimited fields on the same line survive a concurrent patch', async (t) => {
  let taskId = '',
    artifactId = ''
  const original = '线路：北行 | 复核：空 | 数量：15\n'
  const latest = original.replace('复核：空', '复核：王鑫')
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name, body: original } }
    if (i === 2) return { tool: 'read_material', args: { source: artifactId } }
    if (i === 3) {
      app.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: latest })
      return {
        tool: 'edit_document',
        args: { artifactId, version: 1, edits: [{ before: '数量：15', after: '数量：19' }] },
      }
    }
    return { text: '已交接' }
  })
  taskId = app.send({ kind: 'task.start', agentId: 'default', text: '准备交接记录' }).taskId!
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  app.send({ kind: 'task.send', taskId, text: '将数量改成 19' })
  await until(() => app.work.item(taskId).task.status !== 'running')
  assert.equal(app.work.item(taskId).task.status, 'done')
  assert.equal(readEdition(app.db, taskId, artifactId, 3).toString(), latest.replace('15', '19'))
})
test('a neighbouring field may change, but an old numeric prefix is never a complete match', async (t) => {
  let taskId = '',
    artifactId = ''
  const body = '航线：南侧 | 复核：空 | 数量：15\n'
  const latest = body.replace('空', '邓简').replace('15', '150')
  const a = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name, body } }
    if (i === 2) return { tool: 'read_material', args: { source: artifactId } }
    if (i === 3) {
      a.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: latest })
      return {
        tool: 'edit_document',
        args: { artifactId, version: 1, edits: [{ before: '数量：15', after: '数量：19' }] },
      }
    }
    return { text: '按要求保留新值。' }
  })
  taskId = a.send({ kind: 'task.start', agentId: 'default', text: '交接初稿' }).taskId!
  await a.result(taskId)
  artifactId = a.work.item(taskId).artifacts[0]!.id
  const { turnId } = a.send({ kind: 'task.send', taskId, text: '把数量改到 19' })
  await until(() => a.work.item(taskId).task.status !== 'running')
  const q = a.work.item(taskId).turns.at(-1)!.requests.at(-1)
  assert.ok(q)
  assert.match(q.detail, /数量：150/)
  a.send({
    kind: 'request.respond',
    taskId,
    turnId: turnId!,
    revision: q.revision,
    requestId: q.id,
    answer: '保留当前稿',
  })
  await a.result(taskId)
  assert.equal(a.work.item(taskId).artifacts.length, 1)
  assert.equal(a.work.item(taskId).artifacts[0]!.version, 2)
  assert.equal(readEdition(a.db, taskId, artifactId, 2).toString(), latest)
})
for (const format of ['docx', 'pptx'] as const)
  test('regenerating a manually edited Office edition requires a choice · ' + format, async (t) => {
    const name = '轮渡交接.' + format
    let id = ''
    const a = await agent(t, (_, i) => {
      if (!i)
        return { tool: 'write_document', args: { name, body: '# 初始记录\n\n## 船次\n\n上午八点' } }
      if (i === 2) return { tool: 'read_material', args: { source: id } }
      if (i === 3)
        return {
          tool: 'write_document',
          args: { name, artifactId: id, version: 2, body: '# 初始记录\n\n## 船次\n\n上午九点' },
        }
      return { text: '请核对。' }
    })
    const taskId = a.send({ kind: 'task.start', agentId: 'default', text: '起草轮渡交接' }).taskId!
    await a.result(taskId)
    const item = () => a.work.item(taskId)
    const doc = item().artifacts[0]!
    id = doc.id
    const file = doc.editions[0]!.resource
    const human = await renderOffice(
      name,
      Buffer.from('# 轮渡交接\n\n## 上午八点\n\n现场签收：泉岚'),
      format,
    )
    const upload = a.db.write(() => a.db.put('resources', stash(a.db, name, human)))
    await a.work.execute(
      localOwner,
      envelope(a.db.identity, {
        kind: 'office.save',
        taskId,
        source: file.id,
        base: { artifactId: id, version: 1 },
        result: upload.id,
      }),
      () => {},
    )
    const { turnId } = a.send({ kind: 'task.send', taskId, text: '帮我改为九点，保留现场签收记录。' })
    await until(() => item().task.status !== 'running')
    const q = item().turns.at(-1)!.requests[0]
    assert.ok(q)
    assert.match(q.detail, /整份|重新生成/)
    assert.equal(item().artifacts.length, 1)
    a.send({
      kind: 'request.respond',
      taskId,
      turnId: turnId!,
      requestId: q.id,
      revision: q.revision,
      answer: format === 'docx' ? '另存建议副本' : '保留当前稿',
    })
    const turn = await a.result(taskId)
    assert.equal(turn.status, 'done')
    const latest = item().artifacts.find((row) => row.id === id)!
    assert.equal(latest.version, 2)
    assert.equal(latest.editions.at(-1)!.resource.hash, upload.hash)
    assert.equal(item().artifacts.length, format === 'docx' ? 2 : 1)
    if (format === 'docx') {
      const copy = item().artifacts.find((row) => row.id !== id)!
      assert.equal(copy.derivedFrom?.version, 2)
      assert.match(copy.name, /副本.*\.docx$/)
      const read = await preview(a.db, copy.editions[0]!.resource)
      assert.ok(read.kind === 'text' && read.text.includes('上午九点'))
    }
  })
for (const [subject, filename] of [
  ['记录', '记录.md'],
  ['交班.docx', '交班.docx'],
] as const)
  test('a generated name cannot silently duplicate the current artifact · ' + filename, async (t) => {
    const a = await agent(t, (_, i) =>
      i === 0 || i === 2
        ? {
            tool: 'write_document',
            args: { name: subject, body: i === 0 ? '第一版草稿' : '忘记选择原件的后续草稿' },
          }
        : { text: '请核对。' },
    )
    const taskId = a.send({ kind: 'task.start', agentId: 'default', text: '起草记录' }).taskId!
    await a.result(taskId)
    a.send({ kind: 'task.send', taskId, text: '修改原记录，保留备注' })
    const next = await a.result(taskId)
    assert.equal(next.steps[0]!.status, 'error')
    const docs = a.work.item(taskId).artifacts
    assert.equal(docs.length, 1)
    assert.equal(docs[0]!.name, filename)
    assert.equal(docs[0]!.version, 1)
  })

test('repeating an already merged edit in the same run returns the saved edition without another write', async (t) => {
  let taskId = '',
    artifactId = ''
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name, body: initial } }
    if (i === 2) return { tool: 'read_material', args: { source: artifactId } }
    if (i === 3) app.send({ kind: 'artifact.edit', taskId, artifactId, version: 1, text: signed })
    if (i === 3 || i === 4)
      return {
        tool: 'edit_document',
        args: { artifactId, version: 1, edits: [{ before: '温度：21', after: '温度：24' }] },
      }
    return { text: '已核对' }
  })
  taskId = app.send({ kind: 'task.start', agentId: 'default', text: '准备值班记录' }).taskId!
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  app.send({ kind: 'task.send', taskId, text: '把温度改成 24' })
  const turn = await app.result(taskId)
  const file = app.work.item(taskId).artifacts[0]!
  assert.equal(file.version, 3)
  assert.equal(
    readEdition(app.db, taskId, artifactId, 3).toString(),
    signed.replace('温度：21', '温度：24'),
  )
  assert.deepEqual(
    turn.steps.map((s) => s.status),
    ['done', 'done', 'done'],
  )
  assert.match(turn.steps.at(-1)!.summary, /第 3 版.*未重复保存/)
  assert.ok(turn.steps.at(-1)!.summary.includes(file.editions[2]!.resource.id))
})

test('a guessed translation yields the current task handles, never a guessed read or replacement', async (t) => {
  let artifactId = ''
  const app = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'write_document', args: { name: '另一个任务.md', body: '另一份交接' } }
    if (i === 2) return { tool: 'write_document', args: { name, body: initial } }
    if (i === 4)
      return {
        tool: 'edit_document',
        args: { target: 'shift.md', edits: [{ before: '机房', after: '机房 B' }] },
      }
    if (i === 5) return { tool: 'read_material', args: { source: 'shift.md' } }
    if (i === 6) return { tool: 'read_material', args: { source: artifactId } }
    return { text: '收到。' }
  })
  const start = () => app.send({ kind: 'task.start', agentId: 'default', text: '拟一份交接稿' }).taskId!
  await app.result(start())
  const taskId = start()
  await app.result(taskId)
  artifactId = app.work.item(taskId).artifacts[0]!.id
  app.send({ kind: 'task.send', taskId, text: '查对现有交接文件' })
  const turn = await app.result(taskId)
  assert.deepEqual(
    turn.steps.map((s) => s.status),
    ['error', 'error', 'done'],
  )
  for (const i of [5, 6]) {
    const message = app.calls[i]!.messages.findLast((m) => m.role === 'tool')!.content
    assert.match(message, /值守交接\.md/)
    assert.ok(message.includes(artifactId))
    assert.doesNotMatch(message, /另一个任务|温度：21/)
  }
  assert.equal(turn.steps.at(-1)?.reading?.resource.name, name)
  assert.equal(app.work.item(taskId).artifacts[0]!.version, 1)
})
