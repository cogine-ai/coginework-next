import test from 'node:test'
import assert from 'node:assert/strict'
import { editionDrafts } from '../web/state/edition.ts'
import { drafts, emptyDraft } from '../web/state/drafts.ts'
import { envelope } from '../src/protocol/commands.ts'
function storage(): Storage {
  const m = new Map<string, string>()
  return {
    setItem: (k, v) => {
      m.set(k, v)
    },
    getItem: (k) => m.get(k) ?? null,
    removeItem: (k) => {
      m.delete(k)
    },
    get length() {
      return m.size
    },
    clear: () => m.clear(),
    key: (i) => Array.from(m.keys())[i] ?? null,
  }
}
test('two tabs own independent drafts; an old acknowledgement cannot clear new text or restore sent files', () => {
  const durable = storage(),
    a = storage(),
    b = storage()
  const one = drafts(durable, a, 'A', 'workbench')
  const draft = {
    ...emptyDraft('workbench'),
    text: 'first',
    files: [{ id: '1', name: 'a.csv', size: 10, mime: 'text/csv', hash: 'abc' }],
  }
  one.update(draft)
  const second = drafts(durable, b, 'A', 'workbench')
  second.update({ ...second.current(), text: 'elsewhere' })
  const cmd = envelope(
    { spaceId: 's', generation: 1 },
    { kind: 'task.start', agentId: 'a', text: one.current().text, files: ['1'] },
  )
  one.reserve({ cmd, draft: one.current(), time: 0 })
  one.update(emptyDraft('workbench'))
  one.update({ ...one.current(), text: 'next' })
  const reload = drafts(durable, a, 'A', 'workbench')
  assert.deepEqual(reload.pending()[0]!.cmd, cmd)
  const reopened = drafts(durable, storage(), 'A', 'workbench')
  assert.deepEqual(reopened.pending()[0]!.cmd, cmd)
  assert.deepEqual(drafts(durable, storage(), 'B', 'workbench').pending(), [])
  reload.settle(cmd.commandId)
  assert.equal(reopened.pending().length, 0)
  assert.equal(one.current().text, 'next')
  assert.deepEqual(one.current().files, [])
  assert.equal(second.current().text, 'elsewhere')
  assert.equal(second.current().files[0]?.name, 'a.csv')
})

test('native editing remains the default for ordinary text, notes, code and full drafts', async () => {
  const { stageText } = await import('../web/state/paste.ts')
  const plain = emptyDraft('workbench')
  const long = 'a'.repeat(10001)
  const cells = '姓名\t金额\r\n张三\t100\r\n'
  for (const text of [long.slice(0, 10000), '/笔记 ' + long, '/goal ' + long, 'A\tB\nC'])
    assert.equal(stageText(plain, text), undefined)
  for (const text of ['  /笔记 摘录', '/海报 标题', '/goal foo', '```ts\n'])
    assert.equal(stageText({ ...plain, text }, long), undefined)
  const held = stageText(plain, cells)!
  assert.deepEqual(held.pastes?.[0]?.table, { rows: 2, columns: 2 })
  assert.equal(stageText(held, cells)?.pastes?.[1]?.name, '粘贴的表格-2.tsv')
  assert.equal(stageText({ ...plain, pastes: Array(24).fill(held.pastes![0]) }, long), undefined)
  const local = storage(),
    broken = storage()
  broken.setItem = () => {
    throw Error('quota')
  }
  const draft = drafts(local, broken, 'paste-only', 'default')
  assert.equal(draft.update(held), false)
  assert.deepEqual(draft.current(), emptyDraft('default'))
})

test('draft receipts bind one version, owner and artifact. A late receipt never consumes a new edit or a note', () => {
  const tab = storage()
  const first = editionDrafts(tab, 'host.space.4.device', 'post', 1)
  const previous = first.body.record('first edit')
  const note = first.note.record({ anchor: 'title', text: 'check' })
  const nextVersion = editionDrafts(tab, 'host.space.4.device', 'post', 2)
  assert.equal(nextVersion.other(), 1)
  assert.equal(nextVersion.body.get(), null)
  assert.equal(editionDrafts(tab, 'host.space.5.device', 'post', 1).body.get(), null)
  assert.equal(editionDrafts(tab, 'host.space.4.device', 'post-1', 1).body.get(), null)
  const second = first.body.record('second edit')
  first.body.clear(previous.draft.id)
  assert.deepEqual(first.body.get(), second.draft)
  first.body.clear(second.draft.id)
  assert.deepEqual(first.note.get(), note.draft)
  assert.equal(nextVersion.other(), 1)
  first.note.clear(note.draft.id)
  assert.equal(nextVersion.other(), undefined)
  first.body.record('old')
  tab.setItem = () => {
    throw Error('quota')
  }
  assert.equal(first.body.record('too large').saved, false)
  assert.equal(first.body.get(), null)
})

test('cancelled answers are recoverable in this tab only and never offered after an answer or copied to another request', async () => {
  const { replyKey, returnedReplies, discardReply } = await import('../web/state/replies.ts')
  const home = {
    hostId: 'primary',
    spaceId: 'a',
    generation: 1,
    clientId: 'phone',
  } as import('../src/protocol/views.ts').Home
  const q = {
    id: 'first',
    title: '哪天',
    revision: 1,
    detail: '',
    kind: 'question' as const,
    options: [],
    fields: [
      { prompt: '出发', multiple: false, choices: ['早班'] },
      { prompt: '回程', multiple: true, choices: ['晚上'] },
    ],
  }
  const turn = {
    taskId: 'T',
    id: 'R',
    revision: 1,
    attempt: 1,
    status: 'waiting',
    requests: [q],
    text: '时间',
    files: [],
    model: 'local',
    created: 0,
    reply: '',
    steps: [],
  } as import('../src/protocol/views.ts').Turn
  const tab = storage(),
    key = replyKey(home, turn, q)
  tab.setItem(
    key,
    JSON.stringify([
      { text: '周一', selected: [] },
      { text: '带伞', selected: ['晚上'] },
    ]),
  )
  const scan = () => returnedReplies(tab, home, 'T', [turn])
  assert.deepEqual(scan(), [])
  turn.status = 'stopped'
  assert.equal(returnedReplies(tab, { ...home, generation: 2 }, 'T', [turn]).length, 0)
  assert.equal(returnedReplies(tab, home, 'other', [turn]).length, 0)
  assert.equal(returnedReplies(storage(), home, 'T', [turn]).length, 0)
  const [saved] = scan()
  assert.match(saved!.text, /出发.*周一\n回程.*晚上.*带伞/)
  assert.equal(tab.getItem(key), null)
  assert.deepEqual(returnedReplies(tab, home, 'T', []), [saved])
  turn.attempt++
  turn.status = 'waiting'
  assert.notEqual(replyKey(home, turn, q), key)
  assert.deepEqual(scan(), [saved])
  discardReply(tab, home, 'T', saved!.id)
  assert.deepEqual(scan(), [])
  tab.setItem(
    replyKey(home, turn, q),
    JSON.stringify([{ text: '另一端已回复，不再显示', selected: [] }]),
  )
  turn.requests[0]!.answer = '已回答'
  turn.status = 'done'
  assert.deepEqual(scan(), [])
  assert.equal(tab.getItem(replyKey(home, turn, q)), null)
})
