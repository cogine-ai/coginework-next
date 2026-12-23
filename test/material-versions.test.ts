import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { capture, connectRoot } from '../src/host/files/resources.ts'
import { publisher } from '../src/host/files/publications.ts'
import { usedInputs, changesTo } from '../src/host/files/inputs.ts'
import { evidence } from '../src/host/runtime/evidence.ts'

const source = 'bands.tsv'
const target = 'entry.txt'
const old = '工位\t颜色\t组数\nV14\t蓝\t8\nV29\t棕\t5\n'
const newer = old.replace('蓝\t8', '紫\t2')
async function proposal(t: TestContext, attachment = false) {
  const dir = temp(t),
    table = join(dir, source),
    file = join(dir, target)
  writeFileSync(table, old)
  writeFileSync(file, '工位 V14\n未定\n')
  const a = await agent(t, (_, i) => {
    if (i === 0) return { tool: 'read_material', args: { source: attachment ? '1' : source } }
    if (i === 1 || i === 4) return { tool: 'read_material', args: { source: target } }
    if (i === 2 || i === 5)
      return {
        tool: 'write_document',
        args: { name: target, target, body: '工位 V14\n' + (i === 2 ? '蓝 8' : '紫 2') },
      }
    return { text: '请核对' }
  })
  const root = connectRoot(a.db, dir)
  const { taskId, turnId } = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    files: attachment ? [capture(a.db, root.id, source).id] : [],
    text:
      (attachment ? '按附件这版' : '根据目录最新的 bands.tsv') +
      '，把 V14 的颜色和组数写回 entry.txt 原件。',
  }) as { taskId: string; turnId: string }
  const turn = await a.result(taskId)
  assert.equal(turn.originals?.length, 1, JSON.stringify(turn.originals))
  assert.equal(turn.originals![0]?.stage, 'draft', JSON.stringify(turn.steps))
  const sourceId = turn.originals![0]!.source!.id
  const preview = () => a.work.previewOriginal(taskId, turnId, sourceId)
  const publish = publisher(a.work)
  t.after(() => publish.close())
  const commit = (token: string) =>
    a.send({ kind: 'original.commit', taskId, turnId, sourceId, preview: token }).publicationId!
  return { ...a, file, table, root, turn, taskId, turnId, sourceId, preview, publish, commit }
}

for (const mode of ['preview', 'confirm', 'install', 'missing'] as const)
  test('source fence at ' + mode, async (t) => {
    const a = await proposal(t)
    assert.equal(a.turn.steps[0]!.reading?.point.range?.complete, true)
    assert.ok(evidence(a.db, a.turn).coverage.sources.some((f) => f.name === source))
    if (mode === 'preview' || mode === 'missing') {
      if (mode === 'missing') unlinkSync(a.table)
      else writeFileSync(a.table, newer)
      assert.throws(a.preview, /依据有变化.*bands.tsv/)
    } else {
      const p = a.preview()
      assert.deepEqual(p.sources?.[0]?.keys, ['V14'])
      if (mode === 'install') {
        const id = a.commit(p.token)
        writeFileSync(a.table, newer)
        await a.publish.settle(id)
        const record = a.db.require('publications', id)
        assert.equal(record.state, 'failed')
        assert.match(record.message!, /依据有变化/)
      } else {
        writeFileSync(a.table, newer)
        assert.throws(() => a.commit(p.token), /依据有变化/)
      }
    }
    assert.match(readFileSync(a.file, 'utf8'), /未定/)
    assert.equal(a.work.item(a.taskId).task.status, 'partial')
  })

test('unrelated row changes keep a precise preview valid; a duplicate key invalidates it', async (t) => {
  const a = await proposal(t)
  const p = a.preview()
  writeFileSync(a.table, old.replace('V29', 'V14'))
  assert.throws(() => a.commit(p.token), /依据有变化/)
  writeFileSync(a.table, old.replace('棕', '橙'))
  await a.publish.settle(a.commit(p.token))
  assert.match(readFileSync(a.file, 'utf8'), /蓝 8/)
  writeFileSync(a.table, newer)
  await a.publish.settle(a.commit(a.preview().token))
  assert.match(readFileSync(a.file, 'utf8'), /未定/)
})

test('a partial row hint cannot hide another named row or a new record in a total', async (t) => {
  const a = await proposal(t)
  const inputs = (text: string) => usedInputs(a.db, { ...a.turn, text }, [{ source, keys: ['V14'] }])
  const pair = inputs('同步 V14 与 V29 的两项结果')
  const total = inputs('合计所有工位，但只在 V14 旁标总数')
  assert.deepEqual(pair?.[0]?.keys, ['V14', 'V29'])
  assert.equal(total?.[0]?.keys, undefined)
  writeFileSync(a.table, old + 'V23\t绿\t3\n')
  assert.deepEqual(changesTo(a.db, pair), [])
  assert.equal(changesTo(a.db, total).length, 1)
  writeFileSync(a.table, old.replace('棕', '铜'))
  assert.equal(changesTo(a.db, pair).length, 1)
})

test('recompute refreshes the selected dependencies and requires a new diff decision', async (t) => {
  const a = await proposal(t)
  const p = a.preview()
  writeFileSync(a.table, newer)
  const next = a.send({
    kind: 'original.refresh',
    taskId: a.taskId,
    turnId: a.turnId,
    sourceId: a.sourceId,
    version: 1,
  })
  const turn = await a.result(a.taskId)
  const id = turn.originals?.[0]?.source?.id
  assert.ok(id, JSON.stringify(turn))
  const preview = a.work.previewOriginal(a.taskId, next.turnId!, id)
  assert.notEqual(preview.token, p.token)
  assert.match(preview.patch, /紫 2/)
  assert.throws(() => a.commit(p.token), /更新的改稿/)
  assert.match(readFileSync(a.file, 'utf8'), /未定/)
  const { publicationId } = a.send({
    kind: 'original.commit',
    taskId: a.taskId,
    turnId: turn.id,
    sourceId: id,
    preview: preview.token,
  })
  await a.publish.settle(publicationId!)
  assert.equal(readFileSync(a.file, 'utf8'), '工位 V14\n紫 2\n')
})

test('targeted recompute only edits the chosen file, keeps good outputs and flags stale siblings without reissuing them', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, source), old)
  writeFileSync(join(dir, target), 'V14 待定\n')
  const write = (name: string, body: string, original?: string) => ({
    tool: 'write_document',
    args: { name, body, target: original },
  })
  const a = await agent(
    t,
    (_req, i) =>
      [
        { tool: 'read_material', args: { source } },
        { tool: 'read_material', args: { source: target } },
        write(target, 'V14 蓝', target),
        write('label.json', '{"color":"蓝"}'),
        { text: '待确认' },
        write('extra.txt', '不应保留'),
        write(target, 'V14 紫', target),
        { text: '只更新 V14' },
      ][i] ?? { text: '完成' },
  )
  const root = connectRoot(a.db, dir)
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [root.id],
    text: '按 bands.tsv 的 V14 颜色更新 entry.txt 并写回原件，另存 label.json。',
  }).taskId!
  const original = await a.result(taskId)
  assert.equal(original.verified?.name, 'label.json')
  writeFileSync(join(dir, source), newer)
  const receipt = a.send({
    kind: 'original.refresh',
    taskId,
    turnId: original.id,
    sourceId: original.originals![0]!.source!.id,
    version: 1,
  })
  const refreshed = await a.result(taskId)
  assert.equal(receipt.turnId, refreshed.id)
  assert.equal(refreshed.steps[0]?.status, 'error')
  assert.match(refreshed.steps[0]!.summary, /选中的原件/)
  assert.equal(refreshed.expected?.[0]?.state, 'pending')
  assert.deepEqual(refreshed.expected?.[0]?.stale, ['bands.tsv（V14） 已换版'])
  assert.match(
    refreshed.outcome?.remaining.find((r) => r.kind === 'output')?.detail ?? '',
    /label.json.*单独更新/,
  )
  assert.equal(refreshed.originals?.length, 1)
  assert.equal(refreshed.originals?.[0]?.stage, 'draft')
  assert.equal(a.calls.length, 8)
  const results = a.work.item(taskId).artifacts
  assert.equal(results.find((f) => f.name === 'label.json')?.version, 1)
  assert.equal(
    results.find((f) => f.name === 'extra.txt'),
    undefined,
  )
  const id = refreshed.originals![0]!.source!.id
  assert.match(a.work.previewOriginal(taskId, refreshed.id, id).patch, /V14 紫/)
  assert.equal(readFileSync(join(dir, target), 'utf8'), 'V14 待定\n')
})

test('an explicit dated attachment remains reproducible even when the directory file changes', async (t) => {
  const a = await proposal(t, true)
  writeFileSync(a.table, newer)
  const p = a.preview()
  assert.equal(p.sources?.[0]?.policy, 'snapshot')
  await a.publish.settle(a.commit(p.token))
  assert.equal(readFileSync(a.file, 'utf8'), '工位 V14\n蓝 8\n')
})
