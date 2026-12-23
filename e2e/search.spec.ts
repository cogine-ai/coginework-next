import { test, expect, button, capture, fits } from './fixtures.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/host/store.ts'
import { linkFile, append } from '../src/host/files/artifacts.ts'
import { stash } from '../src/host/files/resources.ts'
import { Client } from '../src/protocol/client.ts'
import type { startHost } from '../src/host/server.ts'

test('retrieve the first of 110 results and 265 inputs via original wording, a note and paged files', async ({
  page: p,
}) => {
  const root = mkdtempSync(join(tmpdir(), 'cw-history-'))
  const main: typeof import('../src/host/server.ts') = await import(
    new URL('../dist/host/server.js', import.meta.url).href
  )
  let host: Awaited<ReturnType<typeof startHost>> | undefined
  try {
    const db = new Store(root),
      taskId = 'large-task'
    try {
      db.write(() => {
        db.task({
          id: taskId,
          agentId: 'default',
          title: '库存月结',
          created: 1,
          updated: 9000,
          status: 'done',
          archived: false,
          paused: false,
          pinned: false,
          model: 'workbench',
          roots: [],
          origin: 'direct',
        })
        for (let n = 1; n <= 265; n++) {
          const ref = stash(db, '附件' + n + '.txt', Buffer.from('参考正文'))
          db.put('resources', ref)
          linkFile(db, taskId, ref)
          if (n > 110) continue
          const turnId = 'turn-' + n
          db.turn({
            id: turnId,
            taskId,
            created: n,
            status: 'done',
            model: 'workbench',
            attempt: 1,
            files: [ref.id],
            text: '请复核第 ' + n + ' 号资料',
            reply: n === 1 ? '旧仓库在云栖路' : '已验收 ' + n,
            requests: [],
            revision: 0,
            steps: [],
          })
          const result = stash(db, '验收' + n + '.md', Buffer.from('# 结果 ' + n))
          append(
            db,
            {
              id: 'art-' + n,
              taskId,
              kind: 'markdown',
              name: result.name,
              editions: [],
              version: 0,
              notes:
                n === 1
                  ? [
                      {
                        anchor: '行一',
                        text: '这个数字是原样保留的',
                        id: 'one',
                        version: 1,
                        created: n,
                      },
                    ]
                  : [],
            },
            result,
            { turn: db.require('turns', turnId) },
          )
        }
      })
    } finally {
      db.close()
    }
    host = await main.startHost({ root, port: 0, modelEnv: { CW_OFFLINE: '1' } })
    const client = new Client(host.url, host.secret)
    const current = await client.item(taskId)
    expect(current.artifacts.length).toBeLessThan(30)
    let prior = current
    while (prior.before) prior = await client.item(taskId, prior.before)
    expect(prior.artifacts.map((a) => a.id)).toContain('art-1')
    await p.goto(host.url)
    await button(p, '搜索任务').click()
    const d = p.getByRole('dialog')
    const input = d.getByRole('textbox')
    await input.fill('云栖')
    await expect(d).toContainText('旧仓库在云栖路')
    await button(d, '查看原文').click()
    await expect(d).toContainText('请复核第 1 号资料')
    await capture(p, 'original')
    await button(d, '返回搜索结果').click()
    await input.fill('原样保留')
    await button(d, '打开成果').click()
    const panel = p.locator('.inspector')
    await expect(panel).toContainText('验收1.md')
    await expect(panel).toContainText('结果 1')
    await button(panel, '返回资料').click()
    for (let i = 0; i < 2; i++) await button(panel, '更多成果').click()
    await expect(panel.locator('.result-file')).toHaveCount(110)
    for (let i = 0; i < 6; i++) await button(panel, '更多资料').click()
    await panel.getByText('附件1.txt', { exact: false }).click()
    await expect(panel).toContainText('参考正文')
    await fits(p)
  } finally {
    await p.close()
    await host?.close()
    rmSync(root, { recursive: true, force: true })
  }
})
