import type { TestContext } from 'node:test'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../../src/protocol/commands.ts'
import { Store, localOwner } from '../../src/host/store.ts'
import { Work } from '../../src/host/work.ts'
import { catalogFor, compatible } from '../../src/host/runtime/models.ts'
import { openRuntime } from '../../src/host/runtime/index.ts'
import { temp, until } from '../helpers.ts'
import { chatService } from './chat-service.ts'

// Use the same public local protocol as a user-defined compatible provider.
export async function agent(
  t: TestContext,
  respond: Parameters<typeof chatService>[0],
  localQwen = false,
) {
  const service = await chatService(respond, localQwen ? { id: 'qwen3-test' } : undefined)
  const provider = localQwen ? 'ollama' : 'loopback'
  const db = new Store(temp(t))
  const models = createModels()
  models.setProvider(
    compatible({
      id: provider,
      name: 'test',
      baseUrl: service.baseUrl,
      models: [{ id: service.model, vision: false, window: 32768 }],
    }),
  )
  const work = new Work(db, catalogFor(models, provider + '/' + service.model))
  let runtime = await openRuntime(work)
  t.after(async () => {
    await runtime.close()
    db.close()
    await service.close()
  })
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  return {
    calls: service.calls,
    db,
    work,
    send,
    get runtime() {
      return runtime
    },
    async restart() {
      await runtime.close()
      runtime = await openRuntime(work)
    },
    async result(id: string) {
      await until(() => !work.item(id).task.active, 'terminal result')
      return work.item(id).turns.at(-1)!
    },
  }
}
