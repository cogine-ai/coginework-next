import test from 'node:test'
import assert from 'node:assert/strict'
import { createModels } from '@earendil-works/pi-ai/models'
import { envelope, type Action } from '../src/protocol/commands.ts'
import { Store, localOwner } from '../src/host/store.ts'
import { Work } from '../src/host/work.ts'
import { catalogFor } from '../src/host/runtime/models.ts'
import { findTasks, ensureIndex, recallTurns, excerptOf } from '../src/host/search.ts'
import { taskPage, originalTurn } from '../src/host/queries.ts'
import { temp } from './helpers.ts'
test('literal Chinese, quotes, wildcard punctuation and late matches survive rebuild and respect archive, source task and agent', (t) => {
  const path = temp(t)
  let db = new Store(path)
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const agent = send({
    kind: 'agent.save',
    name: '另一个助手',
    memory: '不应检索到的私有偏好',
    instructions: '按需处理',
    color: 'pine',
    revision: 0,
  }).entityId!
  const result = send({ kind: 'task.start', agentId: agent, text: '核验', title: '原本标题' })
  const id = result.taskId!
  const another = send({ kind: 'task.start', agentId: 'default', text: '核验', title: '不相干' })
  const answer = '正文'.repeat(2600) + '雾凇片区 零售 · go "left" 100%_退款'
  work.finish(result.turnId!, { status: 'done', reply: answer })
  work.finish(another.turnId!, { status: 'done', reply: '雾凇片区' })
  const hits = (q: string, archive = false) => taskPage(db, q, archive, 20, 0, agent).tasks
  for (const query of ['雾', '雾凇', '雾凇片区', 'go "left"', '100%_', '_退', 'GO "', '退款']) {
    assert.deepEqual(
      hits(query).map((t) => t.id),
      [id],
    )
  }
  for (const query of ['不应检索到', '100AA退款', '_无', '100%Z', '" OR *', '雾 凇', '雾凇片串'])
    assert.deepEqual(hits(query), [])
  assert.ok(findTasks(db, '雾凇片区', false, 5, 0, agent).tasks[0]!.match!.excerpt.includes('雾凇片区'))
  assert.ok(excerptOf(answer, '退款').includes('100%'))
  assert.equal(recallTurns(db, id, '雾凇片区')[0]?.id, result.turnId!)
  assert.equal(recallTurns(db, another.taskId!, '退款').length, 0)
  assert.throws(() => originalTurn(db, another.taskId!, result.turnId!), /不可用/)
  assert.throws(() =>
    db.write(() => {
      const row = db.require('turns', result.turnId!)
      db.turn({ ...row, reply: '应当回滚' })
      throw Error('rollback')
    }),
  )
  assert.equal(hits('应当回滚').length, 0)
  send({ kind: 'task.update', taskId: id, title: '已经换名', archived: true })
  assert.equal(hits('原本标题', true).length, 0)
  assert.equal(hits('已经换名', true)[0]?.id, id)
  assert.equal(hits('雾凇').length, 0)
  db.sql.exec('DROP TRIGGER cw_index_update;DROP TABLE cw_search')
  db.close()
  db = new Store(path)
  assert.equal(hits('雾凇', true)[0]?.id, id)
  ensureIndex(db.sql, true)
  assert.equal(hits('雾凇', true).length, 1)
})
test('retired queue messages and the older wording of edits are not active search results', (t) => {
  const db = new Store(temp(t))
  t.after(() => db.close())
  const work = new Work(db, catalogFor(createModels()))
  const send = (a: Action) => work.dispatch(localOwner, envelope(db.identity, a))
  const taskId = send({ kind: 'task.start', agentId: 'default', text: '先处理' }).taskId!
  const turnId = send({ kind: 'task.send', taskId, text: '旧的短语' }).turnId!
  const rows = (q: string) => taskPage(db, q).tasks
  assert.equal(rows('旧的短语').length, 1)
  send({ kind: 'queue.edit', taskId, turnId, revision: 0, text: '新的短语' })
  assert.equal(rows('旧的短语').length, 0)
  assert.equal(rows('新的短语').length, 1)
  send({ kind: 'queue.remove', taskId, turnId, revision: 1 })
  assert.equal(rows('新的短语').length, 0)
})
