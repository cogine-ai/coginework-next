import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { numericMaterial, likelyNumbers } from '../src/host/runtime/computations.ts'
import { connectRoot } from '../src/host/files/resources.ts'
import type { Turn } from '../src/protocol/views.ts'
import { agent } from './fixtures/agent.ts'
import { temp } from './helpers.ts'

const html =
  '<!doctype html><html><head><STYLE data-q=">">/* 10元 */ .w{width:100%}</STYLE></head><body><!-- 75% --><script>let demo="50元"; if(1<2) demo="60%"</script><button style="width:100%">登记</button></body></html>'
test('offer numeric tools for the material on the page, ignore inline styles, comments and code', () => {
  for (const data of [
    html,
    '<!-- 1.25元 --><div>外观</div>',
    '<style>/*75%*/',
    '<script type="module">const fee="$ 12"</script>',
  ]) {
    assert.equal(numericMaterial(data, true), false)
  }
  for (const data of ['7.25 元', '85&#37;', '¥ 500', '<b>7</b>&nbsp;折', '2.5 kg', '45%']) {
    assert.equal(numericMaterial(html.replace('登记', data), true), true, data)
  }
  assert.equal(numericMaterial('10%'), true)
  assert.equal(likelyNumbers({ text: '把按钮宽度设为 100%，背景改为蓝色。' } as Turn), false)
  assert.equal(likelyNumbers({ text: '费用按 100% 的价格计算。' } as Turn), true)
})

for (const hasPrice of [false, true])
  test(
    'an unnamed page remains testable with the right tools before and after a read · ' + hasPrice,
    async (t) => {
      const name = 'sheet.html',
        body = hasPrice ? html.replace('登记', '登记 45 元') : html
      const app = await agent(
        t,
        (_, i) =>
          [
            { tool: 'write_document', args: { name, body } },
            { text: '已保存。' },
            { tool: 'read_material', args: { source: name } },
            { text: '登记' },
          ][i] ?? { text: '登记' },
        true,
      )
      const taskId = app.send({
        kind: 'task.start',
        agentId: 'default',
        text: '写一个登记页面 sheet.html。',
      }).taskId!
      const first = await app.result(taskId)
      assert.equal(first.status, 'done', first.error)
      app.send({ kind: 'task.send', taskId, text: '刚才这个页面的按钮上写的什么？' })
      const second = await app.result(taskId)
      assert.equal(second.steps[0]?.status, 'done', second.steps[0]?.summary)
      const before = app.calls[2]!,
        after = app.calls[3]!
      assert.ok(before.tools?.some((t) => t.function.name === 'try_page'))
      assert.equal(
        after.tools?.some((t) => t.function.name === 'calculate'),
        hasPrice,
      )
      if (!hasPrice) assert.deepEqual(after.tools, before.tools)
      assert.deepEqual(after.messages[0], before.messages[0])
    },
  )

test('local progress observations preserve the system prefix, no fake user messages or persistent tool output', async (t) => {
  const path = temp(t)
  writeFileSync(join(path, 'book.md'), '请继续查取。')
  const app = await agent(
    t,
    (_, i) =>
      i <= 2 ? { tool: 'read_material', args: { source: 'book.md' } } : { text: '尚缺后续材料。' },
    true,
  )
  const taskId = app.send({
    kind: 'task.start',
    agentId: 'default',
    text: '请查看 book.md 的记录。',
    roots: [connectRoot(app.db, path).id],
  }).taskId!
  const end = await app.result(taskId)
  const follow = app.calls.find((r) =>
    r.messages.some((m) => m.role === 'tool' && m.content.includes('主机记录')),
  )
  assert.ok(follow)
  assert.deepEqual(follow.messages[0], app.calls[0]!.messages[0])
  assert.deepEqual(
    follow.messages.filter((m) => m.role === 'user'),
    app.calls[0]!.messages.filter((m) => m.role === 'user'),
  )
  assert.ok(!end.steps.some((s) => s.summary.includes('主机记录')))
})

test('a sheet used as evidence does not push an unsolicited analysis tool into the prompt', async (t) => {
  const dir = temp(t)
  writeFileSync(join(dir, 'audit.tsv'), '柜号\t结论\nP22\t待查\n')
  const a = await agent(
    t,
    (_, i) =>
      !i ? { tool: 'read_material', args: { source: 'audit.tsv' } } : { text: '缺可用凭据。' },
    true,
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    roots: [connectRoot(a.db, dir).id],
    text: '只有 audit.tsv 中 P22 的结论为“收妥”才写 dispatch.txt，否则不要生成。',
  }).taskId!
  await a.result(taskId)
  assert.ok(a.calls[0]!.tools?.some((x) => x.function.name === 'check_delivery'))
  assert.deepEqual(a.calls[0]!.tools, a.calls[1]!.tools)
  assert.equal(a.work.item(taskId).artifacts.length, 0)
})
