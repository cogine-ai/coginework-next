import { createModels } from '@earendil-works/pi-ai/models'
import {
  fauxAssistantMessage as answer,
  fauxProvider,
  fauxToolCall as call,
} from '@earendil-works/pi-ai/providers/faux'
import { Store, localOwner } from '../../src/host/store.ts'
import { Work } from '../../src/host/work.ts'
import { envelope } from '../../src/protocol/commands.ts'
import { catalogFor } from '../../src/host/runtime/models.ts'
import { openRuntime } from '../../src/host/runtime/index.ts'

const [folder, mode] = process.argv.slice(2)
if (!folder || !mode) throw Error('requires temporary directory and fault name')
const db = new Store(folder)
const models = createModels()
const provider = fauxProvider({ tokensPerSecond: 0 })
models.setProvider(provider.provider)
provider.setResponses([
  answer([call('ask_user', { question: '选择工作日' }, { id: 'question' })], { stopReason: 'toolUse' }),
])
const work = new Work(db, catalogFor(models, 'faux/faux-1'))
if (mode === 'publication') {
  work.dispatch(localOwner, JSON.parse(process.argv[4]!))
  process.exit(78)
}
if (mode === 'waiting') await openRuntime(work)
const receipt = work.dispatch(
  localOwner,
  envelope(db.identity, { kind: 'task.start', agentId: 'default', text: 'A' }, 'duplicate-crash'),
)
if (mode === 'waiting') {
  while (work.item(receipt.taskId!).task.status !== 'waiting')
    await new Promise((r) => setTimeout(r, 5))
}
// Deliberately never close either database.
process.exit(78)
