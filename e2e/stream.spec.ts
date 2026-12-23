import { test, button, expect, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'

test.use({ configurable: true })
test('a quiet model keeps its last partial answer when switching away and back during generation', async ({
  page: p,
  space,
}) => {
  const release = Promise.withResolvers<void>()
  const service = await chatService(() => ({
    text: '这段话只发送一次。',
    hold: release.promise,
    tail: '现在完成。',
  }))
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '等待期间切到别处')
    await expect(p.locator('.live-text')).toContainText('这段话只发送一次。')
    await button(p, '新建任务').click()
    await expect(p.locator('.live-text')).toHaveCount(0)
    await p.locator('.nav-task').filter({ hasText: '等待期间切到别处' }).click()
    await expect(p.locator('.live-text')).toContainText('这段话只发送一次。', { timeout: 3000 })
    await p.reload()
    await expect(p.locator('.live-text')).toContainText('这段话只发送一次。')
    release.resolve()
    await expect(p.locator('.answer')).toContainText('这段话只发送一次。现在完成。')
    expect(service.calls).toHaveLength(1)
  } finally {
    release.resolve()
    await service.close()
  }
})

test('an interrupted text delta recovers from the running host without replaying the model', async ({
  page: p,
  space,
}) => {
  const gates = Array.from({ length: 4 }, () => Promise.withResolvers<void>())
  const sections = ['甲🙂', '乙', '丙', '丁']
  async function* parts() {
    for (let i = 1; i < sections.length; i++) {
      await gates[i - 1]!.promise
      yield sections[i]!
    }
  }
  const service = await chatService(() => ({
    text: sections[0]!,
    parts: parts(),
    hold: gates[3]!.promise,
    tail: '。',
  }))
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.addInitScript(() => {
      const indicator = () => document.documentElement.dataset
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, opts?: EventSourceInit) {
          super(url, opts)
          this.addEventListener('message', (e) => {
            const data = JSON.parse(e.data)
            if (data.type === 'live') indicator().full = data.text
            if (data.type === 'append') {
              indicator().last = data.text
              if (data.text === '乙') e.stopImmediatePropagation()
            }
          })
        }
      }
    })
    await p.goto(space.host.url)
    await submit(p, '生成四个段落')
    const output = p.locator('.live-text')
    const log = p.locator('html')
    await expect(log).toHaveAttribute('data-full', '甲🙂')
    await expect(output).toHaveText('甲🙂')
    gates[0]!.resolve()
    await expect(log).toHaveAttribute('data-last', '乙')
    gates[1]!.resolve()
    await expect(log).toHaveAttribute('data-last', '丙')
    await expect(log).toHaveAttribute('data-full', '甲🙂乙丙')
    await expect(output).toHaveText('甲🙂乙丙')
    gates[2]!.resolve()
    await expect(log).toHaveAttribute('data-last', '丁')
    await expect(output).toHaveText('甲🙂乙丙丁')
    gates[3]!.resolve()
    await expect(p.locator('.answer')).toContainText('甲🙂乙丙丁。')
    expect(service.calls).toHaveLength(1)
  } finally {
    gates.forEach((g) => g.resolve())
    await service.close()
  }
})

test('the model wait, scheduled retry and next attempt survive reconnect without sending another turn', async ({
  page: p,
  space,
}) => {
  const headers = Promise.withResolvers<void>()
  const service = await chatService((_body, i) =>
    i === 0
      ? { status: 503, error: 'Service unavailable (internal-provider-id)' }
      : { beforeHeaders: headers.promise, text: '已经恢复。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.addInitScript(() => {
      const seen = new Set<string>()
      window.EventSource = class extends EventSource {
        constructor(url: string | URL, options?: EventSourceInit) {
          super(url, options)
          this.addEventListener('message', (event) => {
            const data = JSON.parse(event.data)
            if (data.type !== 'live' || !data.modelWait) return
            if (event.data.includes('internal-provider-id')) seen.add('exposed')
            seen.add(data.modelWait.phase + '-' + data.modelWait.attempt)
            document.documentElement.dataset.waits = [...seen].join(' ')
          })
        }
      }
    })
    await p.goto(space.host.url)
    await submit(p, '如果服务繁忙，等它恢复')
    const progress = p.getByRole('status', { name: '模型进度' })
    await expect(p.locator('html')).toHaveAttribute('data-waits', /retry-1/)
    await expect(p.locator('html')).not.toHaveAttribute('data-waits', /exposed/)
    await expect(progress).toContainText('第 2 次尝试')
    await expect(progress).toContainText(/等待模型答复.*[1-9] 秒/)
    expect(service.calls).toHaveLength(2)
    await p.setViewportSize({ width: 375, height: 760 })
    await p.reload()
    await expect(progress).toContainText(/第 2 次尝试.*[1-9] 秒/)
    await expect(p.locator('.human')).toHaveCount(1)
    await capture(p, 'model-progress-phone')
    await fits(p)
    headers.resolve()
    await expect(p.locator('.answer')).toContainText('已经恢复。')
    await expect(progress).toHaveCount(0)
    expect(service.calls).toHaveLength(2)
  } finally {
    headers.resolve()
    await service.close()
  }
})
test('stop preserves the visible partial answer and copy action after reload, ignoring late bytes', async ({
  page: p,
  space,
}) => {
  const release = Promise.withResolvers<void>()
  const service = await chatService(() => ({
    text: '已校对两笔退款。',
    hold: release.promise,
    tail: '不应该追加。',
  }))
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '逐笔核对')
    await expect(p.locator('.live-text')).toHaveText('已校对两笔退款。')
    await button(p, '停止当前运行').click()
    await expect(p.getByText('已停止当前运行')).toBeVisible()
    release.resolve()
    await p.reload()
    await expect(p.locator('.answer')).toContainText('已校对两笔退款。')
    await expect(p.locator('.answer')).not.toContainText('不应该追加')
    await expect(button(p, '复制回答')).toBeEnabled()
    const item = await space.api.item((await space.api.home()).tasks[0]!.id)
    expect(item.turns[0]).toMatchObject({ status: 'stopped', reply: '已校对两笔退款。' })
    expect(service.calls).toHaveLength(1)
  } finally {
    release.resolve()
    await service.close()
  }
})

test('live GFM keeps settled blocks and code, scrolls wide tables and never mounts remote images or raw HTML', async ({
  page: p,
  space,
}) => {
  const next = Promise.withResolvers<void>()
  const done = Promise.withResolvers<void>()
  const first =
    '## 对账 &amp; 说明\n\n| 部门 | 此月收入合计 | 上月收入合计 | 变动金额 | 核对人员 |\n|---|---:|---:|---:|---|\n| 华东 | 2,350 | 2,300 | +50 | 李明 |\n\n- [x] 复核 **总额**\n- [ ] 发出\n\n'
  const code = '```ts\nconst share = 2 < 3 && 5 > 4\n\nconst ok = true'
  const tail =
    '\n```\n\n[查看资料][source] · ![远程图](https://example.invalid/pic) · [不安全](javascript:alert(0))\n\n<img src="https://example.invalid/nope" alt="字段">\n\n[source]: https://example.org/doc'
  const service = await chatService(() => ({
    text: first + code,
    parts: (async function* () {
      await next.promise
      yield '\nconst sum = 50'
    })(),
    hold: done.promise,
    tail,
  }))
  const visited: string[] = []
  await p.route('https://example.invalid/**', async (r) => {
    visited.push(r.request().url())
    await r.abort()
  })
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.setViewportSize({ width: 375, height: 812 })
    await p.goto(space.host.url)
    await submit(p, '提供简明核对明细')
    const reply = p.locator('.answer')
    await expect(reply.locator('.live-text h2')).toHaveText('对账 & 说明')
    const table = reply.locator('.table-wrap')
    await expect(table).toContainText('2,350')
    const left = await table.evaluate((el) => {
      el.setAttribute('data-proof', 'present')
      el.scrollLeft = el.scrollWidth
      return el.scrollLeft
    })
    expect(left).toBeGreaterThan(0)
    await expect(reply.locator('pre code')).toContainText('const ok = true')
    await expect(reply.getByRole('checkbox').first()).toBeChecked()
    next.resolve()
    await expect(reply.locator('.live-text pre code')).toContainText('const sum = 50')
    expect(await table.evaluate((el) => el.scrollLeft)).toBe(left)
    await expect(table).toHaveAttribute('data-proof', 'present')
    await fits(p)
    await capture(p, 'stream-markdown')
    done.resolve()
    await expect(reply.locator('.live-text')).toHaveCount(0)
    await expect(reply.locator('.prose table')).toHaveCount(1)
    await expect(table).toHaveAttribute('data-proof', 'present')
    expect(await table.evaluate((el) => el.scrollLeft)).toBe(left)
    await expect(reply.locator('.prose pre code')).toHaveText(
      'const share = 2 < 3 && 5 > 4\n\nconst ok = true\nconst sum = 50',
    )
    await expect(reply.getByRole('link')).toHaveCount(1)
    await expect(reply.getByRole('link', { name: '查看资料' })).toHaveAttribute(
      'href',
      'https://example.org/doc',
    )
    await expect(reply.locator('.prose img')).toHaveCount(0)
    expect(visited).toEqual([])
    await fits(p)
    await capture(p, 'complete-markdown')
  } finally {
    next.resolve()
    done.resolve()
    await service.close()
  }
})
