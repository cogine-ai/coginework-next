import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'

test.use({ configurable: true })

test('a phone can close the search, receive a bounded draft and finish it without rerunning tools', async ({
  page: p,
  space,
}) => {
  const gate = Promise.withResolvers<void>()
  const service = await chatService((_, i) => {
    if (i === 0) return { tool: 'read_material', args: { source: '1' } }
    if (i === 1) return { text: '准备查询另一台机器。', hold: gate.promise }
    if (i === 2) return { text: '只能确认队列收到', finish: 'length' }
    if (i === 3) return { text: '   ' }
    return { text: '队列已收到请求，执行结果尚未核实。' }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto(space.host.url)
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: 'queue.log',
      mimeType: 'text/plain',
      buffer: Buffer.from('dispatch accepted id=391'),
    })
    await submit(p, '查明请求是否已完成')
    await expect(p.getByText('准备查询另一台机器。')).toBeVisible()
    await button(p, '用已有资料回答').click()
    await expect(p.getByText(/已收到结束检索的要求/)).toBeVisible()
    gate.resolve()
    await expect(button(p, '继续生成答复')).toBeVisible()
    await p.reload()
    await expect(p.getByText('只能确认队列收到')).toBeVisible()
    await fits(p)
    await capture(p, 'resume-phone')
    await button(p, '继续生成答复').click()
    await expect(p.getByText('队列已收到请求，执行结果尚未核实。')).toBeVisible()
    expect(service.calls).toHaveLength(5)
    for (const call of service.calls.slice(2)) expect(call.tools?.length ?? 0).toBe(0)
    await fits(p)
  } finally {
    gate.resolve()
    await service.close()
  }
})

test('only a file reference backed by this turn opens the exact reading, even after a same-name update', async ({
  page: p,
  space,
}) => {
  const service = await chatService((_, i) =>
    i === 0
      ? { tool: 'read_material', args: { source: '1', query: 'queueDepth' } }
      : {
          text: '队列上限是 12，见 `limits.ts`。未查到 `missing.ts`。\n\n[`limits.ts`](https://example.org)\n\n```text\nlimits.ts\n```',
        },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto(space.host.url)
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: 'limits.ts',
      mimeType: 'text/plain',
      buffer: Buffer.from('export const queueDepth = 12'),
    })
    await submit(p, '查明队列上限并附上相对路径')
    const reference = button(p, '打开已查阅的文件 limits.ts')
    await expect(reference).toHaveCount(1, { timeout: 5000 })
    await expect(button(p, '打开已查阅的文件 missing.ts')).toHaveCount(0)
    await expect(p.locator('.prose a button, .prose pre button')).toHaveCount(0)
    await space.api.upload('limits.ts', Buffer.from('export const queueDepth = 77'))
    await p.reload()
    await reference.click()
    const pane = p.getByRole('complementary', { name: '资料和成果' })
    await expect(pane.locator('mark')).toHaveText('queueDepth')
    await expect(pane).toContainText('= 12')
    await fits(p)
    await capture(p, 'reference-phone')
  } finally {
    await service.close()
  }
})

test('check the selected worker before approving and reconcile a lost acknowledgment against a later query', async ({
  page: p,
  space,
}) => {
  const log = join(space.root, 'worker-test.log')
  const service = await chatService((req, index) => {
    if (index === 0) return { tool: 'mcp_catalog', args: { server: 'build' } }
    if (index >= 4) return { text: '目标节点已查到，原始提交没有收到回执。' }
    const name = index === 2 ? 'assign' : 'inspect'
    const list = JSON.parse(req.messages.find((m) => m.role === 'tool')!.content)
    const version = list.find((row: { name: string }) => row.name === name).version
    return {
      tool: 'mcp_call',
      args: {
        server: 'build',
        tool: name,
        version,
        parameters: name === 'assign' ? '{"worker":"west","revision":7}' : '{}',
      },
    }
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await button(p, '扩展').click()
    const d = p.getByRole('dialog')
    await d.getByRole('button', { name: /^添加 MCP 服务/ }).click()
    await d.getByLabel('传输方式').selectOption('stdio')
    await d.getByLabel('服务标识').fill('build')
    await d.getByLabel('用途').fill('构建队列')
    await d.getByLabel('可执行文件').fill(process.execPath)
    await d
      .getByLabel('启动参数')
      .fill([resolve('test/fixtures/dispatch.mjs'), log, 'disconnect'].join('\n'))
    await button(d, '运行并读取工具').click()
    await d.getByLabel('inspect', { exact: true }).check()
    await d.getByLabel(/我确认此工具只读/).check()
    await d.getByLabel('assign', { exact: true }).check()
    await d.locator('summary').filter({ hasText: '写入核对' }).click()
    await d.getByText('高级配置', { exact: true }).click()
    const rules = d.getByLabel(/核对条件或操作定义（JSON）/)
    await rules.fill('{')
    await button(d, '启用所选工具').click()
    await expect(d.getByRole('alert')).toContainText('JSON 数组')
    await rules.fill(
      JSON.stringify([
        {
          tool: 'assign',
          label: '可用显存',
          left: {
            read: 'inspect',
            select: { rows: 'workers', key: 'id', argument: 'worker' },
            field: 'freeGiB',
          },
          op: 'gte',
          right: { read: 'inspect', field: 'job.requiredGiB' },
          unit: 'GiB',
        },
        {
          tool: 'assign',
          label: '派发节点',
          after: true,
          left: { read: 'inspect', field: 'job.worker' },
          op: 'eq',
          right: { argument: 'worker' },
        },
      ]),
    )
    await button(d, '启用所选工具').click()
    await expect(button(d, '停用build')).toBeVisible()
    await button(d, '完成').click()
    await p.setViewportSize({ width: 390, height: 844 })
    await submit(p, '把这次构建派给资源足够的节点，再确认结果。')
    await expect(button(p, '允许一次')).toBeVisible()
    await expect(p.locator('.question .check-target')).toContainText('worker = west')
    await expect(p.locator('.question .check-facts')).toContainText('可用显存 48 GiB，要求至少 32 GiB')
    await expect(p.locator('.question .check-facts')).toContainText('提交后核对 派发节点')
    const args = p.locator('.question .check-params pre')
    const original = await args.innerText()
    const settings = await p.context().newPage()
    await settings.goto(space.host.url)
    await button(settings, '设置').click()
    const language = settings.locator('.language-select select')
    await language.selectOption('en')
    await expect(p.locator('.question .check-facts')).toContainText(
      '可用显存 48 GiB, requires at least 32 GiB',
    )
    await expect(p.locator('.question .check-facts')).toContainText('Verify after submission: 派发节点')
    await expect(args).toHaveText(original)
    await expect(p.locator('.toast')).toHaveCount(0)
    await fits(p)
    await capture(p, 'approval-en')
    await language.selectOption('auto')
    await settings.close()
    await button(p, '查看依据 build / inspect').click()
    await expect(p.locator('.doc-scroll')).toContainText('"revision":7')
    await button(p, '收起资料栏').click()
    await expect(p.getByText('已连接 build', { exact: true })).toHaveCount(0)
    await fits(p)
    await capture(p, 'approval-phone')
    await button(p, '允许一次').click()
    await expect(p.getByText(/查询结果与预期相符/)).toBeVisible()
    await expect(p.getByText(/没有确定回执/)).toBeVisible()
    await expect(p.locator('.action-receipt')).toContainText('派发节点')
    await p.reload()
    await button(p, '查看核对记录').click()
    await expect(p.locator('.doc-scroll')).toContainText('"worker":"west"')
    await button(p, '收起资料栏').click()
    await fits(p)
    await capture(p, 'readback-phone')
    await p.getByPlaceholder('填写核对依据').fill('已在构建明细中查到 B-91 的唯一派发记录')
    await button(p, '已执行').click()
    await expect(p.getByText(/人工已核对，确认执行/)).toBeVisible()
    expect(
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s).name),
    ).toEqual(['inspect', 'assign', 'inspect'])
  } finally {
    await service.close()
  }
})

test('request review once, inspect the contradiction on a phone and open the immutable evidence', async ({
  page: p,
  space,
}) => {
  const quote = 'south-3 last contact 05:16 UTC — offline'
  const gate = Promise.withResolvers<void>()
  const provider = await chatService((_, i) =>
    i === 1
      ? {
          beforeHeaders: gate.promise,
          text: JSON.stringify({
            verdict: 'contradiction',
            claim: '全部探针在线',
            reason: '南区第三个探针已离线。',
            source: 'S1',
            quote,
          }),
        }
      : { text: i === 0 ? '全部探针在线。' : '更正，南区有一个探针离线。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: 'probes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('north-1 online\n' + quote),
    })
    await button(p, '使用方法').click()
    await p.getByRole('menuitem', { name: /独立复核/ }).click()
    await expect(button(p, '取消独立复核')).toBeVisible()
    await submit(p, '核实所有探针是否在线')
    await expect(p.getByText('正在独立核对原件…')).toBeVisible()
    await expect(button(p, '取消独立复核')).toHaveCount(0)
    gate.resolve()
    await expect(p.getByText('南区第三个探针已离线。')).toBeVisible()
    await expect(p.getByText('初稿写道「全部探针在线」')).toBeVisible()
    await expect(button(p, '重试')).toHaveCount(0)
    await capture(p, 'review-desktop')
    await p.setViewportSize({ width: 390, height: 844 })
    await p.reload()
    await expect(p.getByText(quote)).toBeVisible()
    await fits(p)
    await capture(p, 'review-phone')
    await button(p, '核对原件 probes.txt').click()
    await expect(p.getByRole('complementary', { name: '资料和成果' }).locator('mark')).toHaveText(quote)
    await button(p, '收起资料栏').click()
    await submit(p, '据此更正')
    await expect(p.getByText('更正，南区有一个探针离线。')).toBeVisible()
    expect(provider.calls).toHaveLength(3)
  } finally {
    gate.resolve()
    await provider.close()
  }
})

test('per-question citations and a read-only follow up on the missing item only', async ({
  page: p,
  space,
}) => {
  const piece = {
    source: 'S1',
    quote: '寄存点为北楼',
    claim: '',
    reason: '寄存点一致',
    verdict: 'passed',
  }
  const provider = await chatService((_, i) => ({
    text: [
      '寄存点为北楼',
      JSON.stringify({ item1: piece, item2: { verdict: 'inconclusive', reason: '没有回答开放时间' } }),
      '开放时间是上午九点。',
      JSON.stringify({ item1: { ...piece, quote: '上午九点开放', reason: '时间一致' } }),
    ][i]!,
  }))
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.setViewportSize({ width: 390, height: 844 })
    await p.goto(space.host.url)
    await p.getByLabel('添加文件', { exact: true }).setInputFiles({
      name: '告示.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('寄存点为北楼。上午九点开放。'),
    })
    await button(p, '使用方法').click()
    await p.getByRole('menuitem', { name: /独立复核/ }).click()
    await submit(p, '查看告示。①在哪里寄存？②什么时候开放？')
    const checks = p.getByLabel('逐项复核')
    await expect(checks).toContainText('没有回答开放时间')
    await expect(checks).toContainText('在哪里寄存')
    await fits(p)
    await capture(p, 'review-items')
    await button(p, '补查未通过项').click()
    await expect(p.getByLabel('复核通过')).toContainText('时间一致')
    expect(provider.calls).toHaveLength(4)
    expect(provider.calls[2]?.tools?.some((t) => t.function.name === 'write_document')).toBeFalsy()
    await button(p.getByLabel('复核通过'), '核对原件 告示.txt').click()
    await expect(p.locator('mark').filter({ hasText: '上午九点开放' }).first()).toBeVisible()
  } finally {
    await provider.close()
  }
})
