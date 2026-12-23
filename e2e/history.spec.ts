import { test, expect, button, submit } from './fixtures.ts'
import { envelope } from '../src/protocol/envelope.ts'

test('a newly accepted turn never opens a hole in history while reading above the fold', async ({
  desk: p,
  space,
}) => {
  const id = (await space.send({ kind: 'task.start', agentId: 'default', text: '/提醒 第1条' })).taskId!
  const post = (n: number) =>
    space.send({ kind: 'task.send', taskId: id, text: '/提醒 第' + n + '条', whenBusy: 'queue' })
  for (let n = 2; n <= 31; n++) await post(n)
  await p.goto(space.host.url + '/#task=' + id)
  const rows = p.locator('.human')
  await expect(rows).toHaveCount(25)
  await button(p, '加载较早的消息').click()
  await expect(rows).toHaveCount(31)
  await rows.first().scrollIntoViewIfNeeded()
  await expect(rows.first()).toBeInViewport()
  for (let n = 32; n <= 34; n++) await post(n)
  await expect(rows).toHaveCount(34)
  expect(await rows.allTextContents()).toEqual(
    Array.from({ length: 34 }, (_, i) => '/提醒 第' + (i + 1) + '条'),
  )
  await expect(rows.first()).toBeInViewport()
  await button(p, '跳到最新消息').click()
  await expect(rows.last()).toBeInViewport()
})

test('an open tab reconnects to a new host process and sees later work without submitting its draft', async ({
  desk: p,
  space,
}) => {
  await submit(p, '/提醒 保存历史')
  await expect(p.locator('.answer')).toContainText('保存历史')
  const field = p.getByLabel('工作要求')
  await field.fill('我的未发草稿')
  const api = await space.restart()
  const home = await api.home()
  const post = (what: string) =>
    api.dispatch(
      envelope(home, {
        kind: 'task.send',
        taskId: home.tasks[0]!.id,
        text: '/提醒 ' + what,
        whenBusy: 'queue',
      }),
    )
  await post('重启完成')
  await expect(p.locator('.answer').last()).toContainText('重启完成', { timeout: 12500 })
  await post('继续订阅')
  await expect(p.locator('.answer').last()).toContainText('继续订阅')
  await expect(field).toHaveValue('我的未发草稿')
  expect((await api.item(home.tasks[0]!.id)).turns).toHaveLength(3)
})
