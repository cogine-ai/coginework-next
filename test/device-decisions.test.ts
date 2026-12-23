import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { agent } from './fixtures/agent.ts'
import { printJob } from './fixtures/print-job.ts'
import { temp, until } from './helpers.ts'
import { Connect } from '../src/host/connect.ts'
import { envelope } from '../src/protocol/commands.ts'
import { activity } from '../src/host/activity.ts'
import { taskNotifications } from '../web/state/notifications.ts'
import type { Device } from '../src/protocol/connect.ts'

async function decision(t: TestContext) {
  const sheet = printJob(join(temp(t), 'order'), 'ready', 'NT-140')
  const versions = new Map<string, string>()
  const a = await agent(t, (_, i) => {
    if (i > 2) return { text: '已按印单查回。' }
    const tool = i === 1 ? 'release' : 'sheet'
    return {
      tool: 'mcp_call',
      args: {
        server: 'pressroom',
        tool,
        version: versions.get(tool),
        parameters: JSON.stringify({ id: sheet.id, ...(i === 1 ? { edition: 4 } : {}) }),
      },
    }
  })
  await a.runtime.manageExtensions({
    kind: 'connector',
    revision: a.runtime.extensionView.revision,
    config: sheet.config,
  })
  const list = await a.runtime.manageExtensions({ kind: 'list', id: sheet.config.id })
  for (const tool of list.tools!) versions.set(tool.name, tool.version)
  const connect = new Connect(a.db, 'https://work.example')
  const pair = (key: string, access: Device['access'] = 'control') => {
    const installation = key.repeat(64)
    const d = connect.claim({ installation, label: '随行手机', code: connect.invite(access).code })
    connect.manage({ kind: 'approve', deviceId: d.id, access })
    return () => connect.authorize(installation)!
  }
  const phone = pair('a'),
    other = pair('b'),
    viewer = pair('c', 'view')
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '核实印单后只提交一次。',
  }).taskId!
  const turn = await until(() => a.work.item(taskId).turns.find((v) => v.status === 'waiting'))
  const q = turn.requests[0]!
  const ext = a.runtime.extensions.find((s) => s.id === 'pressroom')!
  const grant = { server: 'pressroom', tool: 'release', version: ext.version! }
  const allow = (d = phone(), scopes = [grant], revision = 0) =>
    connect.manage(
      {
        kind: 'approvals',
        deviceId: d.device!.id,
        expected: { label: '随行手机', state: 'active' },
        revision,
        scopes,
      },
      a.runtime.extensions,
    )
  const cmd = () =>
    envelope(a.db.identity, {
      kind: 'request.respond',
      taskId,
      turnId: turn.id,
      attempt: turn.attempt,
      requestId: q.id,
      revision: q.revision,
      answer: '允许一次',
    })
  return { ...a, taskId, phone, viewer, other, connect, q, allow, sheet, grant, cmd }
}

test('only the chosen paired controller may decide a named connector operation; removal and session pause take effect before submission', async (t) => {
  const a = await decision(t)
  const { grant, allow, other, viewer, phone, cmd, work, connect } = a
  assert.deepEqual(a.q.decision, { kind: 'connector', ...grant })
  assert.deepEqual(activity(a.db).rows[0]!.decision, a.q.decision)
  assert.throws(() => work.dispatch(phone(), cmd()), /主机/)
  assert.throws(() => allow(viewer()), /控制/)
  assert.throws(() => allow(phone(), [{ ...grant, tool: 'sheet' }]), /工具|连接器/)
  assert.throws(() => allow(phone(), [{ ...grant, version: 'f'.repeat(16) }]), /工具|连接器/)
  allow()
  assert.throws(() => allow(), /变化|更新/)
  assert.deepEqual(phone().device!.approvals, [grant])
  const stale = phone()
  assert.throws(() => work.dispatch(other(), cmd()), /主机/)
  assert.throws(() => work.dispatch({ ...stale, origin: 'channel' }, cmd()), /主机/)
  assert.throws(() => work.dispatch(viewer(), cmd()), /查看/)
  connect.manage({ kind: 'pause', paused: true })
  assert.throws(() => work.dispatch(stale, cmd()), /主机/)
  connect.manage({ kind: 'pause', paused: false })
  allow(phone(), [], 1)
  assert.throws(() => work.dispatch(stale, cmd()), /主机/)
  assert.deepEqual(
    a.sheet.events().map((e) => e.name),
    ['sheet'],
  )
  allow(phone(), [grant], 2)
  const once = cmd()
  const receipt = work.dispatch(phone(), once)
  assert.deepEqual(work.dispatch(phone(), once), receipt)
  assert.throws(() => work.dispatch(other(), cmd()), /失效|处理/)
  const turn = await a.result(a.taskId)
  assert.equal(turn.requests[0]!.decidedBy, '随行手机')
  assert.deepEqual(
    a.sheet.events().map((e) => e.name),
    ['sheet', 'release', 'sheet'],
  )
  assert.equal(work.item(a.taskId).task.status, 'done')
})
test('controller notifications change once on a grant, keep host-only decisions local, and never ask viewers for a reply', async (t) => {
  const a = await decision(t)
  const notify = taskNotifications()
  const observe = (handle = a.phone()) =>
    notify({
      tasks: [],
      activity: activity(a.db),
      access: handle.access,
      device: handle.device,
      cursor: a.db.cursor,
    })
  notify({ tasks: [], cursor: 0 })
  assert.match(observe()[0]!.title, /主机/)
  assert.deepEqual(observe(), [])
  a.allow()
  assert.match(observe()[0]!.title, /本机确认/)
  assert.deepEqual(observe(), [])
  a.allow(a.phone(), [], 1)
  assert.match(observe()[0]!.title, /主机/)
  const snapshot = activity(a.db)
  const view = taskNotifications()
  view({ tasks: [] })
  assert.match(view({ tasks: [], activity: snapshot, access: 'view' })[0]!.title, /主机/)
  const q = {
    ...snapshot,
    rows: snapshot.rows.map((v) => ({
      ...v,
      kind: 'question' as const,
      requestId: 'new',
      decision: undefined,
    })),
  }
  assert.match(view({ tasks: [], activity: q, access: 'view' })[0]!.title, /控制端/)
  a.allow(a.phone(), [a.grant], 2)
  const active = a.phone()
  a.connect.manage({ kind: 'revoke', deviceId: active.device!.id })
  assert.throws(() => a.work.dispatch(active, a.cmd()), /主机/)
  assert.equal(a.sheet.events().length, 1)
})
