import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxAssistantMessage as answer, fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { envelope } from '../src/protocol/commands.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { openRuntime } from '../src/host/runtime/index.ts'
import { temp, until } from './helpers.ts'

for (const mode of ['accepted', 'waiting'])
  test('process loss after ' + mode + ' reopens one ticket with one result', async (t) => {
    const folder = temp(t)
    const child = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/crash.ts', import.meta.url)), folder, mode],
      { timeout: 9500, encoding: 'utf8' },
    )
    assert.equal(child.status, 78, child.stderr)
    const db = new Store(folder)
    const models = createModels()
    const provider = fauxProvider({ tokensPerSecond: 0 })
    models.setProvider(provider.provider)
    let calls = 0
    provider.setResponses([
      (i) => {
        calls++
        return answer(
          mode === 'accepted' || JSON.stringify(i.messages).includes('周三') ? 'ok' : 'missing',
        )
      },
    ])
    const work = new Work(db, catalogFor(models, 'faux/faux-1'))
    const runtime = await openRuntime(work)
    try {
      const duplicate = envelope(
        db.identity,
        { kind: 'task.start', agentId: 'default', text: 'A' },
        'duplicate-crash',
      )
      const { taskId, turnId } = work.dispatch(localOwner, duplicate) as {
        taskId: string
        turnId: string
      }
      if (mode === 'waiting') {
        const q = work.item(taskId).turns[0]!.requests[0]!
        work.dispatch(
          localOwner,
          envelope(db.identity, {
            kind: 'request.respond',
            taskId,
            turnId,
            requestId: q.id,
            answer: '周三',
            revision: q.revision,
          }),
        )
      }
      await until(() => work.item(taskId).task.status === 'done', mode)
      assert.equal(work.item(taskId).turns[0]!.reply, 'ok')
      assert.equal(db.list('tasks').length, 1)
      assert.equal(db.list('turns').length, 1)
      assert.equal(calls, 1)
    } finally {
      await runtime.close()
      db.close()
    }
  })
