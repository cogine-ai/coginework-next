import { setTimeout as delay } from 'node:timers/promises'
import { test, expect, button, submit, capture, fits } from './fixtures.ts'
import { chatService, connection } from '../test/fixtures/chat-service.ts'
import type { Page } from '@playwright/test'

test.use({ configurable: true })
const name = '温室.html'
const body = `<!doctype html><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:24px;font:16px/2 sans-serif;color:#173d38}button{border:none;border-radius:12px;padding:14px 22px;background:#176657;color:white;font:inherit}output{display:block;font-size:28px}small{display:block;color:#59877d}</style>
<small>温室记录 · 二区</small><h2>山茶分株</h2>
<output id="total"></output><button id="add">加一盆</button>
<label><input id="ready" type=checkbox>已登记</label><script>
const total=document.querySelector('#total')
let n=Number(localStorage.pots||0)
const update=()=>total.textContent='共 '+n+' 盆'
update()
document.querySelector('#add').onclick=()=>{localStorage.pots=++n;update()}
const check=document.querySelector('#ready')
check.checked=localStorage.getItem('ok')==='1'
check.onchange=()=>{localStorage.setItem('ok',check.checked?'1':'0')}
</script>`
const frame = (p: Page) => p.frameLocator('.page-host iframe')
async function open(p: Page, num = 0) {
  await p.locator('.result-file').last().click()
  await expect(frame(p).locator('#total')).toHaveText('共 ' + num + ' 盆')
}
async function increment(p: Page, n: number) {
  const request = p.waitForResponse(
    (r) => r.url().includes('/api/page-progress') && r.request().method() === 'POST',
  )
  await frame(p).getByRole('button', { name: '加一盆' }).click()
  await expect(frame(p).locator('#total')).toHaveText('共 ' + n + ' 盆')
  expect((await request).ok()).toBe(true)
  await expect(p.locator('.page-options')).toContainText('已保存个人进度')
}
test('the agent tests two widths with isolated storage, then each reader and edition resumes independently', async ({
  page: p,
  browser,
  space,
}) => {
  const provider = await chatService((_, i) =>
    !i
      ? { tool: 'write_document', args: { name, body }, beforeHeaders: delay(320) }
      : i === 1
        ? {
            tool: 'try_page',
            args: { file: name, version: 1, target: '加一盆', expect: '共 1 盆', reopen: true },
          }
        : { text: '温室页已保存。' },
  )
  const other = await browser.newPage({
    viewport: { width: 375, height: 760 },
    hasTouch: true,
    isMobile: true,
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '请制作温室.html 单文件网页，可点加一盆，并确认重开保留。')
    await expect(p.locator('.answer').last()).toContainText('温室页已保存')
    const taskId = (await space.api.home()).tasks[0]!.id
    const item = await space.api.item(taskId)
    const f = item.artifacts[0]!
    expect(f.editions[0]!.trial, JSON.stringify(item.turns[0]?.steps)).toMatchObject({
      state: 'passed',
      action: { reopen: true },
    })
    expect(JSON.stringify(provider.calls.at(-1)?.messages)).toContain('重开后仍符合预期')
    await open(p)
    await expect(p.locator('.page-host iframe')).toHaveAttribute('sandbox', 'allow-scripts')
    await increment(p, 1)
    await frame(p).getByRole('checkbox').check()
    await expect
      .poll(async () => (await space.api.pageProgress({ artifactId: f.id, version: 1 })).entries)
      .toContainEqual(['ok', '1'])
    await p.reload()
    await open(p, 1)
    await expect(frame(p).getByRole('checkbox')).toBeChecked()
    await capture(p, 'greenhouse-desktop')
    const invite = await space.api.manage({ kind: 'invite', access: 'view' })
    if (!('url' in invite)) throw new Error()
    await other.goto(invite.url + '&task=' + taskId)
    await button(other, '申请连接').click()
    await expect(other.locator('.verification')).toBeVisible()
    const device = (await space.api.connections()).devices[0]!
    await space.api.manage({ kind: 'approve', deviceId: device.id, access: 'view' })
    await open(other)
    await increment(other, 1)
    await increment(other, 2)
    await other.reload()
    await open(other, 2)
    await expect(frame(other).getByRole('checkbox')).not.toBeChecked()
    await fits(other)
    await capture(other, 'greenhouse-mobile')
    await space.send({
      kind: 'artifact.edit',
      artifactId: f.id,
      taskId,
      version: 1,
      text: body.replace('山茶分株', '海棠移栽'),
    })
    await p.reload()
    await p.locator('.result-file').last().click()
    await expect(p.getByLabel('接续个人进度')).toContainText('海棠移栽')
    await button(p, '本版从头开始').click()
    await expect(frame(p).locator('#total')).toHaveText('共 0 盆')
    await expect(frame(p).getByText('海棠移栽')).toBeVisible()
    await p.getByLabel('选择成果版本').selectOption('1')
    await expect(frame(p).locator('#total')).toHaveText('共 1 盆')
    await button(p, '重置').click()
    await button(p, '清空本版进度').click()
    await expect(frame(p).locator('#total')).toHaveText('共 0 盆')
    await expect
      .poll(async () => (await space.api.pageProgress({ artifactId: f.id, version: 1 })).entries)
      .toEqual([])
    expect(new TextDecoder().decode(await space.api.download(f.editions[0]!.resource.id))).toEqual(body)
  } finally {
    await other.close()
    await provider.close()
  }
})
test('a failed page is still available, with its fault visible before and after opening', async ({
  page: p,
  space,
  browserName,
}) => {
  const provider = await chatService((_, i) =>
    !i
      ? {
          tool: 'write_document',
          args: { name, body: '<h1>抄表记录</h1><script>throw Error("图表没有加载")</script>' },
          beforeHeaders: delay(300),
        }
      : { text: '已保存，请检查。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '写一个温室.html 单文件记录页。')
    await expect(p.locator('.result-file')).toContainText('试用未通过')
    await p.locator('.result-file').click()
    await expect(p.locator('.page-warning')).toContainText(
      browserName === 'webkit' ? /图表没有加载|页面脚本运行失败，浏览器未提供错误详情/ : /图表没有加载/,
    )
    await button(p, '源码').click()
    await expect(p.locator('.interactive-page pre')).toContainText('throw Error(')
    await expect.poll(async () => (await space.api.home()).tasks[0]?.status).toEqual('partial')
  } finally {
    await provider.close()
  }
})

test('a second window cannot silently overwrite more recent personal entries and can reload them', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((_, i) =>
    i
      ? { text: '已保存。' }
      : { tool: 'write_document', args: { name, body }, beforeHeaders: delay(300) },
  )
  const other = await p.context().newPage()
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '做一份离线的温室.html 给我。')
    await open(p)
    await other.goto(p.url())
    await open(other)
    await increment(p, 1)
    await frame(other).getByRole('checkbox').check()
    await expect(other.locator('.page-warning')).toContainText('另一处')
    await button(other, '重新打开').click()
    await expect(frame(other).locator('#total')).toHaveText('共 1 盆')
    await expect(frame(other).getByRole('checkbox')).not.toBeChecked()
    await increment(other, 2)
    await p.reload()
    await open(p, 2)
  } finally {
    await other.close()
    await provider.close()
  }
})

test('a broken action gets retried against the corrected edition and the scratch data never leaks into the app', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((req, i) => {
    if (!i)
      return {
        tool: 'write_document',
        args: {
          name,
          body: body
            .replace('localStorage.pots=++n', '++n')
            .replace('>加一盆</button>', '><span>加一盆</span><span>0</span></button>'),
        },
        beforeHeaders: delay(350),
      }
    if (i === 1)
      return {
        tool: 'try_page',
        args: { file: name, version: 1, target: '加一盆', expect: '共 1 盆', reopen: true },
      }
    const saved = JSON.stringify(req.messages).match(/artifactId=([a-f0-9-]{36})/)
    if (i === 2 && saved) return { tool: 'read_material', args: { source: saved[1] } }
    if (i === 3 && saved)
      return {
        tool: 'edit_document',
        args: {
          artifactId: saved[1],
          version: 1,
          edits: [{ before: '++n;update()', after: 'localStorage.pots=++n;update()' }],
        },
      }
    return { text: '试用结束。' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '交付温室.html，并试一次增加盆数后能否重开。')
    await expect(p.locator('.answer').last()).toContainText('试用结束')
    const result = await space.api.item((await space.api.home()).tasks[0]!.id)
    const f = result.artifacts[0]!
    expect(
      f.editions.map((e) => e.trial?.state),
      JSON.stringify(result.turns[0]?.steps),
    ).toEqual(['failed', 'passed'])
    expect(f.editions[0]?.trial?.detail).toContain('重开后没有保留')
    expect(result.task.status).toBe('done')
    await open(p)
    await expect(p.locator('.result-file')).toContainText('第 2 版')
    await space.send({
      kind: 'artifact.edit',
      artifactId: f.id,
      taskId: f.taskId,
      version: 2,
      text: '<!--' + 'a'.repeat(78000) + '-->' + body,
    })
    await p.reload()
    await open(p)
    await increment(p, 1)
  } finally {
    await provider.close()
  }
})

test('a refresh during a slow or lost personal save restores the last operation after reconnecting', async ({
  page: p,
  space,
}) => {
  const provider = await chatService((_, i) =>
    i
      ? { text: '已保存。' }
      : { tool: 'write_document', args: { name, body }, beforeHeaders: delay(300) },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '做一份温室.html 离线小工具。')
    await open(p)
    await increment(p, 1)
    let dropped = false
    await p.route('**/api/page-progress?**', async (route) => {
      if (route.request().method() === 'POST' && !dropped) {
        dropped = true
        return route.abort('failed')
      }
      return route.continue()
    })
    await frame(p).getByRole('button', { name: '加一盆' }).click()
    await expect(p.locator('.page-options')).toContainText('进度未保存')
    await p.reload()
    await open(p, 2)
    const f = (await space.api.item((await space.api.home()).tasks[0]!.id)).artifacts[0]!
    await expect
      .poll(async () => (await space.api.pageProgress({ artifactId: f.id, version: 1 })).entries)
      .toContainEqual(['pots', '2'])
  } finally {
    await provider.close()
  }
})

test('a saved action is rechecked across layout whitespace at two widths, without another agent call', async ({
  page: p,
  space,
}) => {
  const panel = `<style>.meter{display:flex;gap:2em}</style>
 <button>收下一张</button><div class="meter"><span>余票</span><span id="count"></span><span>张</span></div>
 <script>const n=document.querySelector('#count');n.textContent=localStorage.tickets||'24'
 document.querySelector('button').onclick=()=>{n.textContent=localStorage.tickets='23'}</script>`
  const provider = await chatService(
    (_, i) =>
      [
        { tool: 'write_document', args: { name: '票夹.html', body: panel }, beforeHeaders: delay(310) },
        { tool: 'try_page', args: { file: '票夹.html', target: '收下一张', expect: '余票 23 张' } },
        { text: '试好了。' },
      ][i] ?? { text: '未预期的请求。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '交付票夹.html，请试用「收下一张」，确认显示「余票 23 张」。')
    await expect(p.locator('.answer').last()).toContainText('试好了')
    const item = await space.api.item((await space.api.home()).tasks[0]!.id)
    const doc = item.artifacts[0]!
    expect(doc.editions[0]?.trial, JSON.stringify(item.turns[0]?.steps)).toMatchObject({
      state: 'passed',
      action: { target: '收下一张', expect: '余票 23 张', reopen: true },
    })
    expect(provider.calls).toHaveLength(3)
    await expect(p.locator('.result-file')).toContainText('已试用「收下一张」')
    await p.locator('.result-file').click()
    await expect(p.locator('.page-check')).toContainText('看到「余票 23 张」')
    await expect(frame(p).locator('#count')).toHaveText('24')
    expect((await space.api.pageProgress({ artifactId: doc.id, version: 1 })).entries).toEqual([])
  } finally {
    await provider.close()
  }
})

test('a different successful control and a numeric prefix cannot clear a failed named example', async ({
  page: p,
  space,
}) => {
  const panel = `<button onclick="out.textContent='剩余 102'">扣一张</button>
 <button onclick="out.textContent='剩余 10'">重新取数</button><output id="out">剩余 11</output>`
  const provider = await chatService(
    (_, i) =>
      [
        { tool: 'write_document', args: { name: '余票.html', body: panel }, beforeHeaders: delay(310) },
        { tool: 'try_page', args: { file: '余票.html', target: '扣一张', expect: '剩余 10' } },
        { tool: 'try_page', args: { file: '余票.html', target: '重新取数', expect: '剩余 10' } },
        { text: '第二个按钮通过。' },
      ][i] ?? { text: '未预期的请求。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '交付余票.html，测试点「扣一张」后应显示「剩余 10」。')
    await expect(p.locator('.answer').last()).toContainText('第二个按钮通过')
    const item = await space.api.item((await space.api.home()).tasks[0]!.id)
    const turn = item.turns[0]!
    const result = item.artifacts[0]!.editions[0]?.trial
    expect(result?.state).toBe('passed')
    expect(result?.action?.target).toBe('重新取数')
    expect(result?.pending).toContain('扣一张')
    expect(JSON.stringify(provider.calls.at(-1)?.messages)).toContain('剩余 102')
    expect(turn.pageFailures).toHaveLength(1)
    expect(turn.outcome?.state).toBe('partial')
    await expect(p.locator('.result-file')).toContainText('另有待核对操作')
    await p.locator('.result-file').click()
    await expect(p.locator('.page-check')).toContainText('扣一张')
  } finally {
    await provider.close()
  }
})

test('a blocked native confirmation does not silently succeed or discard the current page', async ({
  page: p,
  space,
}) => {
  const provider = await chatService(
    (_, i) =>
      [
        {
          tool: 'write_document',
          args: {
            name: '草稿.html',
            body: `<button onclick="if(confirm('确认吗'))txt.textContent='空白'">清空</button><output id="txt">有草稿</output>`,
          },
          beforeHeaders: delay(310),
        },
        { tool: 'try_page', args: { file: '草稿.html', target: '清空', expect: '空白' } },
        { text: '保留草稿。' },
      ][i] ?? { text: '未预期的请求。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '请做草稿.html 并试一下清空操作。')
    await expect(p.locator('.answer').last()).toContainText('保留草稿')
    await p.locator('.result-file').click()
    await expect(p.locator('.page-check')).toContainText('不能使用系统弹窗')
    await frame(p).getByRole('button', { name: '清空' }).click()
    await expect(p.locator('.page-warning')).toContainText('不能使用系统弹窗')
    await expect(frame(p).locator('#txt')).toHaveText('有草稿')
  } finally {
    await provider.close()
  }
})

test('a later request can reproduce a failure in the second action and the edit replays both before reopening', async ({
  page: p,
  space,
}) => {
  const file = '入馆.html'
  const panel = `<button id="u">成人入馆</button><button id="v">儿童入馆</button>
 <p id="n"></p><script>
 let count=Number(localStorage.getItem('count')||0)
 function paint(){document.getElementById('n').textContent='在馆 '+count+' 人'}
 function admit(){count+=1;localStorage.setItem('count',String(count));paint()}
 document.getElementById('u').onclick=admit
 document.getElementById('v').onclick=()=>{if(!count)admit()}
 paint()</script>`
  const first = { target: '成人入馆', expect: '在馆 1 人' }
  const next = [{ target: '儿童入馆', expect: '在馆 2 人' }]
  const provider = await chatService((req, i) => {
    if (!i)
      return { tool: 'write_document', args: { name: file, body: panel }, beforeHeaders: delay(300) }
    if (i === 1) return { text: '入馆页已交付。' }
    if (i === 2) return { tool: 'try_page', args: { file, ...first, next, reopen: true } }
    if (i === 3) return { tool: 'read_material', args: { source: file } }
    const id = JSON.stringify(req.messages).match(/artifactId=([a-f0-9-]{36})/)?.[1]
    if (i === 4 && id)
      return {
        tool: 'edit_document',
        args: {
          artifactId: id,
          version: 1,
          edits: [{ before: '()=>{if(!count)admit()}', after: 'admit' }],
        },
      }
    return { text: '修订完成。' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '请为我写一个单文件入馆.html。')
    await expect(p.locator('.answer')).toContainText('入馆页已交付')
    await submit(
      p,
      '请在入馆.html 试点「成人入馆」应为「在馆 1 人」，紧接着点「儿童入馆」应为「在馆 2 人」，检查重开并修复。',
    )
    await expect(p.locator('.answer').last()).toContainText('修订完成')
    const item = await space.api.item((await space.api.home()).tasks[0]!.id)
    const doc = item.artifacts[0]!
    const t = item.turns.at(-1)!
    expect(provider.calls[2]!.tools?.map((s) => s.function.name)).toContain('try_page')
    expect(t.steps.map((s) => s.name)).toEqual(['try_page', 'read_material', 'edit_document'])
    expect(
      doc.editions.map((v) => v.trial?.state),
      JSON.stringify(t.steps),
    ).toEqual(['failed', 'passed'])
    const [old, current] = doc.editions
    expect(old!.trial?.detail).toContain('第 2 步')
    expect(old!.trial?.observed).toContain('在馆 1 人')
    expect(current!.trial?.action).toEqual({ ...first, next, reopen: true })
    expect(current!.trial?.detail).toContain('儿童入馆')
    await expect(p.locator('.result-file').last()).toContainText('已试用连续 2 步')
    expect(t.pageFailures).toBeUndefined()
    expect(t.outcome?.state).toBe('delivered')
    expect(provider.calls).toHaveLength(6)
    await p.locator('.result-file').last().click()
    await expect(frame(p).locator('#n')).toHaveText('在馆 0 人')
    await frame(p).getByRole('button', { name: '成人入馆' }).click()
    await frame(p).getByRole('button', { name: '儿童入馆' }).click()
    await expect(frame(p).locator('#n')).toHaveText('在馆 2 人')
    await expect(p.locator('.page-options')).toContainText('已保存个人进度')
    await p.reload()
    await p.locator('.result-file').last().click()
    await expect(frame(p).locator('#n')).toHaveText('在馆 2 人')
  } finally {
    await provider.close()
  }
})

test('a trial with no version uses the edition just saved and an explicit stale version is rejected', async ({
  page: p,
  space,
}) => {
  const action = { file: name, target: '加一盆', expect: '共 1 盆', reopen: true }
  const provider = await chatService((req, i) => {
    const id = JSON.stringify(req.messages).match(/artifactId=([a-f0-9-]{36})/)?.[1]
    if (i === 0) return { tool: 'write_document', args: { name, body }, beforeHeaders: delay(310) }
    if (i === 1 && id) return { tool: 'read_material', args: { source: id } }
    if (i === 2 && id)
      return {
        tool: 'edit_document',
        args: { artifactId: id, version: 1, edits: [{ before: '山茶分株', after: '山茶移栽' }] },
      }
    if (i === 3) return { tool: 'try_page', args: { ...action, version: 1 } }
    if (i === 4) return { tool: 'try_page', args: action }
    return { text: '计数核验结束。' }
  })
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '做温室.html，改好标题，再确认加一盆后可以重开。')
    await expect(p.locator('.answer').last()).toContainText('计数核验结束')
    const item = await space.api.item((await space.api.home()).tasks[0]!.id)
    const doc = item.artifacts[0]!
    const steps = item.turns[0]!.steps
    expect(steps.slice(-2).map((s) => s.status)).toEqual(['error', 'done'])
    expect(steps.at(-2)?.summary).toContain('version=2')
    expect(steps.at(-1)?.summary).toContain('"version":2')
    expect(doc.editions.map((e) => e.trial?.state)).toEqual(['opened', 'passed'])
    await open(p)
    await expect(frame(p).locator('h2')).toHaveText('山茶移栽')
  } finally {
    await provider.close()
  }
})

test('a prior label and an exploratory click describe the change without proving it or running later steps', async ({
  page: p,
  space,
}) => {
  const control = { file: name, target: '加一盆' }
  const provider = await chatService(
    (_, i) =>
      [
        {
          tool: 'write_document',
          args: { name, body: '<h1>' + '常规说明'.repeat(80) + '</h1>' + body },
          beforeHeaders: delay(360),
        },
        { tool: 'try_page', args: { file: name, target: 'add', expect: '山茶分株', reopen: true } },
        {
          tool: 'try_page',
          args: { ...control, next: [{ target: '加一盆', expect: '共 2 盆' }], reopen: true },
        },
        { tool: 'try_page', args: { file: name, target: 'add', expect: '共 1 盆', reopen: true } },
        { text: '已核对改动。' },
      ][i] ?? { text: '无需再调用。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '做一个温室.html，试着加一盆并重新打开核对。')
    await expect(p.locator('.answer').last()).toContainText('已核对改动')
    const first = (index: number) => {
      const encoded =
        provider.calls[index]?.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? ''
      return encoded.slice(encoded.indexOf('{'))
    }
    expect(first(2)).toContain('"state":"failed"')
    expect(first(2)).toContain('"already":true')
    expect(first(3)).not.toContain('"onReopen"')
    expect(first(3)).toContain('"state":"observed"')
    expect(first(3)).not.toContain('"state":"passed"')
    for (const idx of [2, 3]) {
      expect(first(idx)).toMatch(/"before":"[^"]*共 0 盆/)
      expect(first(idx)).toMatch(/"after":"[^"]*共 1 盆/)
    }
    const item = await space.api.item((await space.api.home()).tasks[0]!.id)
    expect(item.turns[0]?.pageFailures).toBeUndefined()
    expect(item.artifacts[0]?.editions[0]?.trial).toMatchObject({
      state: 'passed',
      action: { target: 'add', reopen: true, expect: '共 1 盆' },
      controls: ['加一盆'],
    })
    await expect(p.locator('.result-file')).toContainText('已试用「加一盆」')
    await open(p, 0)
    await expect(p.locator('.page-check')).toContainText('点按「加一盆」')
  } finally {
    await provider.close()
  }
})

test('an exploration alone reports what changed without claiming a check, and keeps personal data empty', async ({
  page: p,
  space,
}) => {
  const provider = await chatService(
    (_, i) =>
      [
        { tool: 'write_document', args: { name, body }, beforeHeaders: delay(320) },
        { tool: 'try_page', args: { file: name, target: '加一盆', reopen: true } },
        { text: '页面已保存，只观察了点击后的文字。' },
      ][i] ?? { text: '不再试用。' },
  )
  try {
    await space.api.changeModels(connection(provider.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '做一份温室.html，看看点加一盆会怎样。')
    await expect(p.locator('.answer').last()).toContainText('只观察了点击后的文字')
    const item = await space.api.item((await space.api.home()).tasks[0]!.id)
    expect(item.artifacts[0]?.editions[0]?.trial).toMatchObject({
      state: 'observed',
      sample: {
        step: 1,
        before: expect.stringContaining('共 0 盆'),
        after: expect.stringContaining('共 1 盆'),
      },
    })
    await expect(p.locator('.result-file')).toContainText('已操作 · 尚未核对结果')
    await open(p)
    await expect(p.locator('.page-check')).toContainText('操作后')
    await expect(p.locator('.page-check')).toContainText(/重新打开后「.*共 1 盆/)
    await expect(p.locator('.page-check')).not.toContainText('试用通过')
    expect(
      (await space.api.pageProgress({ artifactId: item.artifacts[0]!.id, version: 1 })).entries,
    ).toEqual([])
  } finally {
    await provider.close()
  }
})

test('an additive upgrade resumes the reader, changed units wait for a choice and earlier copies stay independent', async ({
  page: p,
  space,
}) => {
  const service = await chatService((_, i) =>
    !i ? { tool: 'write_document', args: { name, body } } : { text: '登记页已完成。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    await p.goto(space.host.url)
    await submit(p, '请写单文件网页 温室.html。')
    await open(p)
    await increment(p, 1)
    await increment(p, 2)
    const taskId = (await space.api.home()).tasks[0]!.id
    const f = (await space.api.item(taskId)).artifacts[0]!
    const more = body
      .replace('<script>', '<button id="undo">减一盆</button><script>')
      .replace(
        '</script>',
        '\ndocument.getElementById("undo").onclick=()=>{if(n)localStorage.pots=--n;update()}\n</script>',
      )
    await space.send({ kind: 'artifact.edit', artifactId: f.id, taskId, version: 1, text: more })
    await p.reload()
    await open(p, 2)
    await expect(p.locator('.page-options')).toContainText('已接续第 1 版')
    await frame(p).getByRole('button', { name: '减一盆' }).click()
    await expect(frame(p).locator('#total')).toHaveText('共 1 盆')
    await expect
      .poll(async () => (await space.api.pageProgress({ artifactId: f.id, version: 2 })).entries)
      .toContainEqual(['pots', '1'])
    await p.getByLabel('选择成果版本').selectOption('1')
    await expect(frame(p).locator('#total')).toHaveText('共 2 盆')
    await space.send({
      kind: 'artifact.edit',
      artifactId: f.id,
      taskId,
      version: 2,
      text: more.replaceAll('盆', '株'),
    })
    await p.setViewportSize({ width: 360, height: 760 })
    await p.reload()
    await p.locator('.result-file').last().click()
    const decision = p.getByLabel('接续个人进度')
    await expect(decision).toContainText('不做换算')
    await expect(p.locator('.page-host iframe')).toHaveCount(0)
    await fits(p)
    await capture(p, 'progress-unit')
    await button(decision, '确认沿用原值').click()
    await expect(frame(p).locator('#total')).toHaveText('共 1 株')
    await p.reload()
    await p.locator('.result-file').last().click()
    await expect(frame(p).locator('#total')).toHaveText('共 1 株')
  } finally {
    await service.close()
  }
})

test('an earlier unavailable trial is history when the reader opens a working page', async ({
  page: p,
  space,
}) => {
  const service = await chatService((_, i) =>
    !i ? { tool: 'write_document', args: { name, body } } : { text: '已保存。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    // Save before connecting a viewing client. This is the normal CLI case.
    const id = (
      await space.send({ kind: 'task.start', agentId: 'default', text: '做一个单文件网页 温室.html。' })
    ).taskId!
    await expect.poll(async () => (await space.api.item(id)).task.outcome?.state).toBe('delivered')
    const previous = (await space.api.item(id)).artifacts[0]!.editions[0]!.trial!
    expect(previous.state).toBe('unavailable')
    await p.setViewportSize({ width: 375, height: 805 })
    await p.goto(space.host.url + '/#task=' + id)
    await open(p)
    await increment(p, 1)
    const report = p.locator('.page-check')
    await expect(report).toHaveText(/上次自动试用未完成/)
    await expect(report.getByText(previous.detail, { exact: true })).toBeHidden()
    await report.locator('summary').click()
    await expect(report.getByText(previous.detail, { exact: true })).toBeVisible()
    await expect(p.locator('.page-options')).toContainText('已保存个人进度')
    await fits(p)
    await report.locator('summary').click()
    await expect(frame(p).locator('#total')).toHaveText('共 1 盆')
    await capture(p, 'trial-history')
  } finally {
    await service.close()
  }
})

test('a delayed action returns after a host restart on a narrow screen without touching saved progress', async ({
  page: p,
  space,
}) => {
  const service = await chatService((_, i) =>
    !i
      ? { tool: 'write_document', args: { name, body } }
      : i === 1
        ? {
            tool: 'try_page',
            args: {
              file: name,
              target: '加一盆',
              expect: '共 1 盆',
              next: [{ target: '加一盆', expect: '共 2 盆' }],
              reopen: true,
            },
          }
        : { text: '网页已保存，等待实际试用。' },
  )
  try {
    await space.api.changeModels(connection(service.baseUrl))
    const id = (
      await space.send({
        kind: 'task.start',
        agentId: 'default',
        text: '做一个温室.html。请实际点两次「加一盆」，分别看到「共 1 盆」「共 2 盆」，重开后再核对。',
      })
    ).taskId!
    await expect.poll(async () => (await space.api.item(id)).task.outcome?.state).toBe('partial')
    const api = await space.restart()
    const f = (await api.item(id)).artifacts[0]!
    const address = { artifactId: f.id, version: f.version }
    const before = await api.pageProgress(address, { revision: 0, entries: [['pots', '7']] })
    await p.setViewportSize({ width: 375, height: 804 })
    await p.goto(space.host.url + '/#task=' + id)
    const retry = button(p, '在副本上试用')
    await expect(retry).toBeVisible()
    await fits(p)
    await capture(p, 'retry-page')
    await retry.click()
    await expect.poll(async () => (await api.item(id)).task.outcome?.state).toBe('delivered')
    await expect(retry).toHaveCount(0)
    const current = (await api.item(id)).artifacts[0]!.editions[0]!.trial
    expect(current).toMatchObject({
      state: 'passed',
      action: { reopen: true },
      controls: ['加一盆', '加一盆'],
    })
    expect(await api.pageProgress(address)).toEqual(before)
    expect(service.calls).toHaveLength(3)
    await p.reload()
    await p.locator('.result-file').last().click()
    await expect(frame(p).locator('#total')).toHaveText('共 7 盆')
    await fits(p)
    await capture(p, 'retry-passed')
  } finally {
    await service.close()
  }
})
