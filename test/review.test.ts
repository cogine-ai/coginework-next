import test from 'node:test'
import assert from 'node:assert/strict'
import { attach } from '../src/host/files/resources.ts'
import { agent } from './fixtures/agent.ts'
import { until } from './helpers.ts'

const evidence = 'probe A: online\nprobe B: timed out\nprobe C: online'
const quote = 'probe B: timed out'
const request = '检查所有节点是否上线并给出结论。'

test('a reviewer must identify a conflict with the actual answer, not a premise in the question', async (t) => {
  const { send, db, result } = await agent(t, (_, i) =>
    i % 2 === 0
      ? { text: '说法错误。B 节点超时。' }
      : {
          text: JSON.stringify({
            verdict: 'contradiction',
            source: 'S1',
            quote,
            claim: i === 1 ? '全部节点已上线' : undefined,
            reason: 'B 超时，推翻全部节点已上线。',
          }),
        },
  )
  const file = attach(db, 'status.txt', Buffer.from(evidence))
  for (let i = 0; i < 2; i++) {
    const turn = await result(
      send({
        kind: 'task.start',
        agentId: 'default',
        text: '核实“全部节点已上线”',
        files: [file.id],
        review: true,
      }).taskId!,
    )
    assert.equal(turn.review?.status, 'inconclusive')
    assert.match(turn.review?.reason ?? '', /初稿/)
    assert.equal(turn.reply, '说法错误。B 节点超时。')
  }
})

test('opening the author’s own newly written document does not make it an original source', async (t) => {
  let taskId = ''
  const a = await agent(t, (_, i) => {
    if (!i) return { tool: 'write_document', args: { name: 'probe.md', body: evidence } }
    if (i === 1)
      return {
        tool: 'read_material',
        args: { source: a.work.item(taskId).artifacts[0]!.editions[0]!.resource.id },
      }
    if (i === 2) return { text: 'B 连接超时。' }
    return { text: JSON.stringify({ verdict: 'passed', source: 'S1', quote, reason: '与报告一致' }) }
  })
  taskId = a.send({ kind: 'task.start', agentId: 'default', text: request, review: true }).taskId!
  const turn = await a.result(taskId)
  assert.ok(turn.steps[1]?.reading)
  assert.equal(turn.review?.status, 'inconclusive')
  assert.equal(a.calls.length, 3)
})

test('settled independent review is recovered once after a failed terminal commit', async (t) => {
  const a = await agent(t, (_, i) =>
    i === 0
      ? { text: 'B 连接超时。' }
      : { text: JSON.stringify({ verdict: 'passed', source: 'S1', quote, reason: 'B 已超时' }) },
  )
  const file = attach(a.db, 'status.txt', Buffer.from(evidence))
  t.mock.method(console, 'error', (_m: string, e: unknown) => {
    assert.match(String(e), /review storage fault/)
  })
  a.db.sql.exec(`CREATE TEMP TRIGGER block_review BEFORE UPDATE ON items
    WHEN NEW.bucket='turns' AND NEW.state='done'
    BEGIN SELECT RAISE(ABORT,'review storage fault'); END;`)
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: request,
    files: [file.id],
    review: true,
  }).taskId!
  await until(() => a.runtime.live.get(taskId)?.saving)
  a.db.sql.exec('DROP TRIGGER block_review')
  await a.restart()
  const turn = await a.result(taskId)
  assert.equal(turn.review?.status, 'passed', turn.review?.reason)
  assert.equal(turn.review?.evidence?.resourceId, file.id)
  assert.equal(turn.usage?.output, 14)
  assert.equal(a.calls.length, 2)
})

test('a fresh read-only reviewer finds a real counterexample without copying the author history', async (t) => {
  const { send, db, calls, result } = await agent(t, (_, i) => {
    if (!i) return { text: '以前的会话，不能传给核验者。' }
    if (i === 1) return { tool: 'read_material', args: { source: '1' } }
    if (i === 2) return { text: '所有节点均已上线。' }
    return {
      text: JSON.stringify({
        verdict: 'contradiction',
        claim: '所有节点均已上线',
        reason: 'B 节点超时，不能说全部已上线。',
        source: 'S1',
        quote,
      }),
    }
  })
  const taskId = send({ kind: 'task.start', text: '以前的任务', agentId: 'default' }).taskId!
  await result(taskId)
  const source = attach(db, 'probes.log', Buffer.from(evidence))
  send({ kind: 'task.send', taskId, text: request, files: [source.id], review: true })
  const turn = await result(taskId)
  assert.equal(calls.length, 4)
  const reviewer = calls[3]!
  const input = JSON.stringify(reviewer.messages)
  assert.doesNotMatch(input, /以前的|tool_call_id/)
  assert.match(input, /probe B: timed out/)
  assert.match(input, /所有节点均已上线/)
  assert.equal(reviewer.tools?.length ?? 0, 0)
  assert.equal(reviewer.max_tokens, 640)
  assert.match(reviewer.messages.at(-1)!.content, /先摘录/)
  assert.equal(turn.status, 'failed')
  assert.equal(turn.review?.status, 'contradiction')
  assert.equal(turn.review?.claim, '所有节点均已上线')
  assert.equal(turn.review?.evidence?.resourceId, source.id)
  assert.equal(turn.review?.evidence?.quote, quote)
  assert.equal(turn.reply, '所有节点均已上线。')
  assert.equal(turn.usage?.output, 21)
  assert.throws(() => send({ kind: 'run.retry', taskId, turnId: turn.id, attempt: 1 }), /复核/)
  send({ kind: 'task.send', taskId, text: '请据此更正' })
  await result(taskId)
  assert.match(JSON.stringify(calls[4]!.messages.at(-1)), /B 节点超时/)
  assert.match(calls[4]!.messages.at(-1)!.content, /所有节点均已上线/)
})

test('a completed file can pass independent review even without a caption', async (t) => {
  const { send, db, calls, result } = await agent(t, (_, i) => {
    if (!i)
      return { tool: 'write_document', args: { name: '巡检.md', body: '异常设备是 B，等待超时。' } }
    if (i === 1) return { text: '' }
    return {
      text: JSON.stringify({
        verdict: 'passed',
        reason: '报告列出了 B 的超时记录。',
        source: 'S1',
        quote,
      }),
    }
  })
  const file = attach(db, 'status.txt', Buffer.from(evidence))
  const turn = await result(
    send({
      kind: 'task.start',
      agentId: 'default',
      text: '把异常节点写成文档',
      required: 'document',
      files: [file.id],
      review: true,
    }).taskId!,
  )
  assert.equal(turn.status, 'done', turn.error)
  assert.equal(turn.review?.status, 'passed')
  assert.equal(turn.verified?.name, '巡检.md')
  assert.match(JSON.stringify(calls[2]!.messages), /异常设备是 B/)
  assert.equal(turn.review?.evidence?.offset, evidence.indexOf(quote))
})

test('invented citations, missing originals and tool calls cannot produce a pass or run another action', async (t) => {
  const { send, db, calls, result, work } = await agent(t, (_, i) => {
    if (i === 1)
      return {
        text: JSON.stringify({
          verdict: 'passed',
          reason: '检查无误',
          source: 'S1',
          quote: 'probe B: online',
        }),
      }
    if (i === 3) return { tool: 'write_document', args: { name: '越权.md', body: '未经请求的报告' } }
    return { text: 'probe B: online' }
  })
  const file = attach(db, 'status.txt', Buffer.from(evidence))
  for (const files of [[file.id], [file.id], []]) {
    const taskId = send({
      kind: 'task.start',
      agentId: 'default',
      text: request,
      files,
      review: true,
    }).taskId!
    const turn = await result(taskId)
    assert.equal(turn.status, 'failed')
    assert.equal(turn.review?.status, 'inconclusive')
    assert.equal(work.item(taskId).artifacts.length, 0)
  }
  assert.equal(calls.length, 5)
})

test('stop during review preserves the draft, refuses stale edits and settles both states', async (t) => {
  const gate = Promise.withResolvers<void>()
  const { send, db, work, result, calls } = await agent(t, (_, i) =>
    i ? { text: '{}', hold: gate.promise } : { text: '异常设备 B。' },
  )
  t.after(() => gate.resolve())
  const file = attach(db, 'status.txt', Buffer.from(evidence))
  const r = send({
    kind: 'task.start',
    agentId: 'default',
    text: request,
    files: [file.id],
    review: true,
  })
  const target = { taskId: r.taskId!, turnId: r.turnId!, attempt: 1 }
  await until(() => calls.length === 2)
  assert.equal(work.item(target.taskId).turns[0]!.review?.status, 'checking')
  assert.throws(() => send({ kind: 'run.revise', ...target, text: '更改结果', revision: 0 }), /复核/)
  send({ kind: 'run.stop', ...target })
  const turn = await result(target.taskId)
  gate.resolve()
  assert.equal(turn.status, 'stopped')
  assert.equal(turn.review?.status, 'inconclusive')
  assert.equal(turn.reply, '异常设备 B。')
})

for (const mode of ['missing', 'typo', 'wrong-order', 'complete', 'superseded'] as const) {
  test('linked review retains evidence, scoped requirements and path order: ' + mode, async (t) => {
    const a = await agent(t, (_, i) => {
      if (i < 2) return { text: '进度已记录。' }
      if (i === 2)
        return {
          text:
            mode === 'superseded'
              ? '湖岚工坊'
              : mode === 'typo'
                ? '信使.md → 云朝.md → 尾声.md，湖岚工坊'
                : mode === 'wrong-order'
                  ? '云潮.md → 信使.md → 尾声.md，湖岚工坊'
                  : '信使.md → 云潮.md → 尾声.md，湖岚工坊',
        }
      return {
        text: JSON.stringify({
          verdict: 'passed',
          source: 'S1',
          quote: '下一份是 云潮.md',
          reason: '资料一致',
        }),
      }
    })
    const start = attach(a.db, '信使.md', Buffer.from('下一份是 云潮.md'))
    const second = attach(a.db, '云潮.md', Buffer.from('下一份是 尾声.md'))
    const end = attach(a.db, '尾声.md', Buffer.from('核定单位为湖岚工坊。'))
    const taskId = a.send({
      kind: 'task.start',
      agentId: 'default',
      text: '从信使.md 逐份追溯，按顺序列出全部经过的文件名，再给出核定单位。',
      files: [start.id],
    }).taskId!
    const first = await a.result(taskId)
    a.send({
      kind: 'task.send',
      taskId,
      text: '接着查，保留方才的要求。',
      continueFrom: first.id,
      files: mode === 'missing' ? [] : [second.id],
    })
    const mid = await a.result(taskId)
    await a.restart()
    a.send({
      kind: 'task.send',
      taskId,
      text: mode === 'superseded' ? '继续，不再需要列出文件名，只要核定单位。' : '继续给我结论。',
      continueFrom: mid.id,
      files: [end.id],
      review: true,
    })
    const turn = await a.result(taskId)
    if (mode === 'complete' || mode === 'superseded') {
      assert.equal(turn.review?.status, 'passed', turn.review?.reason)
      assert.equal(turn.review?.evidence?.resourceId, start.id)
      assert.match(JSON.stringify(a.calls.at(-1)!.messages), /全部经过的文件名/)
      assert.equal(turn.review?.coverage?.sources.length, 3)
    } else {
      assert.equal(turn.review?.status, 'inconclusive', mode)
      assert.match(turn.review?.reason ?? '', /云潮|顺序|信使/)
    }
  })
}
test('a later edition displaces the same source, even when the old version supports the draft', async (t) => {
  const a = await agent(t, (_, i) =>
    i < 2
      ? { text: '旧批次 FO-43' }
      : {
          text: JSON.stringify({
            verdict: 'passed',
            source: 'S1',
            quote: '旧批次 FO-43',
            reason: '有依据',
          }),
        },
  )
  const original = attach(a.db, '本期.txt', Buffer.from('旧批次 FO-43'))
  const latest = attach(a.db, '本期.txt', Buffer.from('新批次 QS-34'))
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '查本期批次',
    files: [original.id],
  }).taskId!
  await a.result(taskId)
  a.send({
    kind: 'task.send',
    text: '继续，已更正，以新附件为准。',
    taskId,
    files: [latest.id],
    review: true,
  })
  const turn = await a.result(taskId)
  assert.equal(turn.review?.status, 'inconclusive')
  assert.match(JSON.stringify(a.calls.at(-1)!.messages), /新批次 QS-34/)
  assert.equal(turn.review?.coverage?.sources[0]?.resourceId, latest.id)
  assert.ok(turn.review?.coverage?.superseded.includes(original.id))
})

test('local Qwen uses a machine-readable verdict and accepts an empty optional claim only for a verified pass', async (t) => {
  const a = await agent(
    t,
    (_, i) =>
      !i
        ? { text: '北岸收件，单号 R-953。' }
        : {
            text: JSON.stringify({
              verdict: 'passed',
              source: 'S1',
              quote: '已收件 R-953',
              claim: '',
              reason: '收件号一致。',
            }),
          },
    true,
  )
  const ref = attach(a.db, '北岸.txt', Buffer.from('已收件 R-953'))
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '给我北岸的收件单号。',
    review: true,
    files: [ref.id],
  }).taskId!
  const turn = await a.result(taskId)
  assert.equal('response_format' in a.calls[0]!, false)
  assert.match(JSON.stringify(a.calls[1]), /"response_format":\{"type":"json_schema"/)
  assert.equal(turn.review?.status, 'passed')
})
test('an unrelated genuine quote cannot clear a wrong identifier at the end of a verified trail', async (t) => {
  const a = await agent(t, (_, i) =>
    !i
      ? { text: '引导.txt → 终点.txt，核实的交接代码为 JX-821。' }
      : {
          text: JSON.stringify({
            verdict: 'passed',
            source: 'S1',
            quote: '下一站是 终点.txt',
            reason: '原文一致',
          }),
        },
  )
  const files = [
    attach(a.db, '引导.txt', Buffer.from('下一站是 终点.txt。')),
    attach(a.db, '终点.txt', Buffer.from('交接代码为 JX-812。')),
  ].map((v) => v.id)
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '按顺序列出文件名和最终交接代码。',
    files,
    review: true,
  }).taskId!
  const turn = await a.result(taskId)
  assert.equal(turn.review?.status, 'inconclusive')
  assert.match(turn.review?.reason ?? '', /终点\.txt.*JX-812/)
  assert.equal(a.calls.length, 1)
})

test('a single structured review must cover every numbered question, including omitted and unsupported answers', async (t) => {
  const ok = { source: 'S1', quote: '候场在松亭', claim: '', reason: '等候地点一致', verdict: 'passed' }
  const wrong = {
    source: 'S2',
    quote: '集合时间 16:55',
    claim: '集合时间 15:55',
    reason: '时间不一致',
    verdict: 'contradiction',
  }
  const missing = { source: '', quote: '', claim: '', reason: '未答负责人', verdict: 'inconclusive' }
  const a = await agent(
    t,
    (_, i) => ({
      text:
        i === 0
          ? '候场在松亭，集合时间 15:55'
          : JSON.stringify({ item1: ok, item2: wrong, item3: missing }),
    }),
    true,
  )
  const files = ['候场在松亭，负责人郁葵', '集合时间 16:55'].map(
    (line, i) => attach(a.db, i + '.md', Buffer.from(line)).id,
  )
  const turn = await a.result(
    a.send({
      kind: 'task.start',
      agentId: 'default',
      text: '据资料逐项回答。①在哪里候场？②集合时间？③负责人是谁？',
      files,
      review: true,
    }).taskId!,
  )
  assert.equal(turn.review?.status, 'contradiction')
  assert.deepEqual(
    turn.review.items?.map((x) => x.status),
    ['passed', 'contradiction', 'inconclusive'],
  )
  assert.equal(turn.review.items?.[1]?.evidence?.resourceId, files[1])
  assert.match(turn.review.items?.[2]?.question ?? '', /负责人/)
  assert.match(turn.review.items?.[2]?.reason ?? '', /未答/)
  assert.equal(a.calls.length, 2)
  assert.equal(a.calls[1]!.tools?.length ?? 0, 0)
  assert.match(JSON.stringify(a.calls[1]), /item3/)
})

test('a missing item cannot silently pass. A retry checks only unresolved questions and cannot write', async (t) => {
  const pass = { source: 'S1', quote: '从北坡进入', claim: '', verdict: 'passed', reason: '方向正确' }
  const a = await agent(t, (req, i) => {
    if (!i) return { text: '从北坡进入。' }
    if (i === 1) return { text: JSON.stringify({ item1: pass }) }
    if (i === 2) {
      assert(!req.tools?.some((v) => v.function.name === 'write_document'))
      return { text: '出口为西岭' }
    }
    return { text: JSON.stringify({ item1: { ...pass, quote: '出口为西岭', reason: '出口正确' } }) }
  })
  const f = attach(a.db, 'map.md', Buffer.from('从北坡进入，出口为西岭'))
  const id = a.send({
    kind: 'task.start',
    agentId: 'default',
    files: [f.id],
    review: true,
    text: '核对地图。\n1. 从哪进入？\n2. 出口名字？',
  }).taskId!
  const first = await a.result(id)
  assert.equal(first.review?.status, 'inconclusive')
  assert.equal(first.review?.items?.[1]?.status, 'inconclusive')
  const recheck = { kind: 'review.retry', taskId: id, turnId: first.id } as const
  a.send(recheck)
  const second = await a.result(id)
  assert.equal(second.review?.status, 'passed', second.review?.reason)
  assert.deepEqual(
    second.review?.items?.map((i) => i.question),
    ['出口名字？'],
  )
  assert.equal(second.continueFrom, first.id)
  assert.throws(() => a.send(recheck), /新进展/)
})

test('a source that changes while the verifier is answering invalidates only its own finding and can be recaptured', async (t) => {
  const { writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { connectRoot } = await import('../src/host/files/resources.ts')
  const { temp } = await import('./helpers.ts')
  const root = temp(t)
  const names = ['石榴站.md', '松树站.md']
  const original = ['石榴站有空位 63 个', '松树站有空位 29 个']
  const replacement = '松树站有空位 13 个'
  for (const [i, name] of names.entries()) writeFileSync(join(root, name), original[i]!)
  const pass = (n: number, quote: string) => ({
    source: 'S' + n,
    quote,
    verdict: 'passed',
    reason: '数量一致',
    claim: '',
  })
  const a = await agent(t, (_, i) => {
    if (i < 2 || i === 4)
      return { tool: 'workspace_files', args: { root: '1', file: names[i === 4 ? 1 : i] } }
    if (i === 2) return { text: original.join('，') }
    if (i === 3) {
      writeFileSync(join(root, names[1]!), replacement)
      return { text: JSON.stringify({ item1: pass(1, original[0]!), item2: pass(2, original[1]!) }) }
    }
    if (i === 5) return { text: replacement }
    return { text: JSON.stringify({ item1: pass(2, replacement) }) }
  })
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '看两个站点的原件，逐项回答。①石榴站余位？②松树站余位？',
    review: true,
    roots: [connectRoot(a.db, root).id],
  }).taskId!
  const first = await a.result(taskId)
  assert.equal(first.review?.status, 'inconclusive')
  assert.deepEqual(
    first.review.items?.map((x) => x.status),
    ['passed', 'inconclusive'],
  )
  assert.match(first.review.items![1]!.reason, /松树站.*变/)
  assert.match(first.review.reason!, /第 2 项/)
  assert.match(first.review.coverage!.missing.join(''), /松树站/)
  assert.notEqual(a.work.item(taskId).task.status, 'done')
  a.send({ kind: 'review.retry', taskId, turnId: first.id })
  const second = await a.result(taskId)
  assert.deepEqual(second.reviewScope, ['松树站余位？'])
  assert.equal(second.review?.status, 'passed', second.review?.reason)
  assert.equal(second.review.items![0]!.evidence?.quote, replacement)
  assert.ok(second.review.coverage!.superseded.includes(first.review.coverage!.sources[1]!.resourceId))
})
