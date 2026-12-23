import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'
import { connectRoot, readResource } from '../src/host/files/resources.ts'

for (const mode of ['correct', 'stale', 'nonunique', 'disputed', 'insufficient'] as const)
  test(
    'a grounded counterexample authorizes one isolated correction, then a fresh independent check · ' +
      mode,
    async (t) => {
      const root = temp(t),
        path = join(root, 'track.txt')
      const quote = '北线关闭，改走东线'
      writeFileSync(path, '当日：' + quote + '。')
      const a = await agent(t, (_, i) => {
        if (i === 0) return { tool: 'read_material', args: { source: 'track.txt' } }
        if (i === 1)
          return {
            tool: 'write_document',
            args: { name: 'plan.md', body: '# 运输安排\n北线开放，照常通行。\n' },
          }
        if (i === 2) return { text: '计划已保存。' }
        if (i === 3)
          return {
            text: JSON.stringify({
              verdict: 'contradiction',
              claim: '北线开放',
              reason: '北线与通告不符',
              source: 'S1',
              quote: mode === 'insufficient' ? '无此资料' : quote,
            }),
          }
        if (i === 4) {
          if (mode === 'stale') writeFileSync(path, '线路又变化了。')
          return {
            text: JSON.stringify({
              edits: [
                {
                  before: mode === 'nonunique' ? '旧值不存在' : '北线开放，照常通行',
                  after: '北线关闭，改走东线',
                },
              ],
              reply: '改走东线。',
            }),
          }
        }
        if (mode === 'disputed')
          return {
            text: JSON.stringify({
              verdict: 'contradiction',
              claim: '东线',
              reason: '仍有不同意见',
              source: 'S1',
              quote,
            }),
          }
        return {
          text: JSON.stringify({ verdict: 'passed', quote, reason: '符合当日通告', source: 'S1' }),
        }
      })
      const taskId = a.send({
        kind: 'task.start',
        text: '根据 track.txt 生成 plan.md 运输安排。',
        roots: [connectRoot(a.db, root).id],
        agentId: 'default',
        review: true,
      }).taskId!
      const turn = await a.result(taskId)
      const file = a.work.item(taskId).artifacts[0]!
      const revised = mode === 'correct' || mode === 'disputed'
      assert.equal(file.version, revised ? 2 : 1, JSON.stringify(turn.review))
      assert.equal(a.calls.length, revised ? 6 : mode === 'insufficient' ? 4 : 5)
      assert.ok(a.calls.slice(3).every((c) => !c.tools?.length))
      assert.equal(turn.status, mode === 'correct' ? 'done' : 'failed')
      assert.equal(
        turn.review?.status,
        mode === 'correct' ? 'passed' : mode === 'insufficient' ? 'inconclusive' : 'contradiction',
      )
      if (revised) {
        assert.match(readResource(a.db, file.editions[0]!.resource).toString(), /北线开放/)
        assert.match(readResource(a.db, file.editions[1]!.resource).toString(), /改走东线/)
        assert.equal(turn.amendment?.issue.evidence?.quote, quote)
        const last = a.calls.at(-1)!.messages.at(-1)!.content
        assert.doesNotMatch(last, /北线开放|仍有不同意见/)
        assert.match(last, /改走东线/)
      }
      await a.restart()
      assert.equal(a.work.item(taskId).artifacts[0]!.version, file.version)
    },
  )
