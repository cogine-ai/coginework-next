#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { dataRoot, loadEndpoint } from './endpoint.ts'
import { join, resolve, basename, dirname } from 'node:path'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from '../protocol/client.ts'
import { envelope, type Action } from '../protocol/envelope.ts'
import { check } from './errors.ts'
import { actionStatus } from '../protocol/outcome.ts'

const help = `CogineWork Next

  cw serve [--home <dir>] [--port 4747] [--plugin <trusted.mjs> ...]
           [--connect-url <origin> --connect-port 4748 --listen <ip>]
           [--cert <file> --key <file>] [--relay <host-dir>]
  cw prepare-relay <https://site> <new-dir> [--connect-port 4748] [--relay-port 7443]
  cw reindex [--home <dir>]
  cw doctor [--home <dir>] | backup <new-dir> [--home <dir>]
  cw restore <backup-dir> --home <new-dir>
  cw import <copy-dir|backup.zip> --source <name> --space <oldId> [--agent <oldId>] [--with-memory] [--apply]
  cw status | tasks [query] | show <taskId> | agents | usage [days]
  cw watch-preview <rootId> <relativePath> ['<条件 JSON>']
  cw watch-save '<计划 JSON>' <sampleHash> [--request-id <key>]
  cw method-inspect <directory> [--map skill:ref=local]
  cw method-import <directory> [--agent <id>] [--map mcp:ref=local]
  cw method-example <methodId> [--model <id>] [--wait]
  cw method-export <methodId> <new-directory> [--example "要求" --checks "验收条件" [--file <公开文本>] [--needs <json>]]
  cw skill-inspect <directory> | skill-import <directory> [--skill <id>]
  cw trace <taskId> <turnId>
  cw sources <taskId> | source <taskId> <GitHub URL> [--revision <n>]
  cw send "消息" [--require file|document|word|presentation|pdf|workbook|design|cut] [--task <id> [--continue-from <turnId>]] [--agent <id>] [--model <id>] [--method <id> | --skill <id>]
          [--file <path> ...] [--original <path>] [--dir <folder> ...] [--request-id <key>] [--wait] [--think] [--review]
  cw wait <taskId> [--turn <turnId>] [--timeout <seconds>]
  cw stop <taskId> | revise <taskId> "新要求" [--file <path> ...] [--require <类型>|none]
  cw revise <taskId> --finish-reading
  cw answer <taskId> <questionId> "回答"
  cw prepare <taskId> <questionId> "先独立查阅的内容" [--draft <name> ...]
  cw method-try <taskId> <questionId> "新材料与试用要求" [--file <path> ...] [--wait]
  cw rerun <taskId> <turnId> "新消息" [--model <id>] [--file <path> ...] [--wait] [--review]
  --review 要求模型独立核对本轮原件，额外调用一次模型。没有可核对的原件时无法通过。
  cw fork <taskId> [--turn <id>] [--aside]
  cw download <resourceId> <path> | bundle <artifactId> <version> <archive-path> | root <folder>
  cw publish <taskId> <artifactId> <version> <folder> <name> [--request-id <key>]
  cw check-file <publicationId>
  cw recall <taskId> <publicationId> <previewToken>
  wait 与 --wait 返回 0 表示本轮完成，1 表示停止、失败或未执行，2 表示回执不明，3 表示等待处理或排队。
  cw followups <taskId>
  cw followup <taskId> <id> <revision> check|pause|resume|continue|finish|dismiss
  cw event <taskId> <id> <server> <subject> <version> record.changed|connector.online
  cw review-retry <taskId> <turnId> [--wait] [--request-id <key>]
  cw original-accept <taskId> <turnId> <sourceId> <version> [--request-id <key>]
  cw original-diff <taskId> <turnId> <sourceId>
  cw original-group <taskId> <turnId> <apply|undo> <sourceId> <token> <sourceId> <token> ... [--request-id <key>]
  cw original-apply <taskId> <turnId> <sourceId> <token> [--request-id <key>]
  --original 指定工作目录中的 UTF-8 文本原件生成待审改稿（含 JSON、CSV、HTML 和代码，至多 512 KiB）。每次应用或撤销都需核对差异及对应的 token。
  cw check-connect | devices | invite [--view] | approve <deviceId> [--view] | revoke <deviceId>
  cw device-approval <deviceId> <server> <tool> grant|remove
  cw rename-device <deviceId> "设备名称"
  cw pause | resume | action '<json>'
  cw mcp [--client <name>] [--workspace]
  cw acp [--client <name>] [--agent <id>] [--model <id>]

设置 CW_HOME 或 --home 指向主机数据目录，默认 ~/.coginework-next。`
const string = { type: 'string' } as const
const boolean = { type: 'boolean' } as const
function port(text: string | undefined, fallback: number) {
  const n = text === undefined ? fallback : Number(text)
  check(Number.isInteger(n) && n >= 0 && n <= 65535, 'bad_port', '端口范围为 0 至 65535')
  return n
}
const print = (data: unknown) => console.log(JSON.stringify(data, null, 2))
export async function main(argv: string[]) {
  const {
    positionals: [command, ...args],
    values: v,
  } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      home: string,
      port: string,
      name: string,
      client: string,
      workspace: boolean,
      source: string,
      space: string,
      apply: boolean,
      'with-memory': boolean,
      'connect-url': string,
      relay: string,
      'relay-port': string,
      'connect-port': string,
      listen: string,
      cert: string,
      key: string,
      task: string,
      agent: string,
      model: string,
      method: string,
      example: string,
      checks: string,
      needs: string,
      map: { type: 'string', multiple: true },
      require: string,
      original: string,
      skill: string,
      turn: string,
      'request-id': string,
      'continue-from': string,
      revision: string,
      plugin: { type: 'string', multiple: true },
      file: { type: 'string', multiple: true },
      draft: { type: 'string', multiple: true },
      dir: { type: 'string', multiple: true },
      wait: boolean,
      think: boolean,
      review: boolean,
      'finish-reading': boolean,
      timeout: string,
      aside: boolean,
      view: boolean,
      help: boolean,
    },
  })
  const root = dataRoot(v.home)
  if (!command || v.help || command === 'help') return console.log(help)
  if (command === 'prepare-relay') {
    check(args.length === 2 && args[0] && args[1], 'missing', '请指定 HTTPS 站点地址与新的输出目录')
    const { prepareRelay } = await import('./relay.ts')
    return print(
      prepareRelay(args[0], args[1], port(v['connect-port'], 4748), port(v['relay-port'], 7443)),
    )
  }
  if (command === 'reindex') {
    check(existsSync(join(root, 'work.sqlite')), 'missing', '找不到原工作空间')
    const { Store } = await import('./store.ts')
    const { ensureIndex } = await import('./search.ts')
    const db = new Store(root)
    try {
      ensureIndex(db.sql, true)
      const { ensureOrigins } = await import('./files/origins.ts')
      ensureOrigins(db.sql, true)
      return print({
        documents: Number(db.sql.prepare('SELECT count(*) AS n FROM cw_search').get()?.n),
      })
    } finally {
      db.close()
    }
  }
  if (command === 'doctor' || command === 'backup' || command === 'restore') {
    const { doctor, backup, restore } = await import('./migration/backup.ts')
    if (command === 'doctor') return print(doctor(root))
    check(args.length === 1 && args[0], 'missing', '请指定备份目录')
    if (command === 'backup') return print(backup(root, args[0]))
    check(v.home, 'missing', '请用 --home 明确指定一个新的恢复目录')
    return print(restore(args[0], root))
  }
  if (command === 'import') {
    check(args[0] && v.source && v.space, 'missing', '请提供旧版副本路径、--source 和 --space')
    const { importLegacy } = await import('./migration/archive.ts')
    return print(
      await importLegacy({
        root,
        from: args[0],
        source: v.source,
        space: v.space,
        agent: v.agent,
        apply: v.apply,
        withMemory: v['with-memory'],
      }),
    )
  }
  if (command === 'serve') {
    const [{ startHost }, { telegramConfig }, { feishuConfig }] = await Promise.all([
      import('./server.ts'),
      import('./telegram.ts'),
      import('./channel/feishu.ts'),
    ])
    const address = v['connect-url'] ?? process.env.CW_CONNECT_URL
    const relay = v.relay ?? process.env.CW_CONNECT_RELAY
    const cert = v.cert ?? process.env.CW_CONNECT_CERT
    const key = v.key ?? process.env.CW_CONNECT_KEY
    if (relay)
      check(
        !v['connect-url'] && !v.listen && !v['connect-port'],
        'relay_options',
        '请使用发布目录里的地址和端口',
      )
    const host = await startHost({
      root,
      plugins: v.plugin,
      telegram: telegramConfig(),
      feishu: feishuConfig(),
      port: port(v.port ?? process.env.CW_PORT, 4747),
      name: v.name,
      remote: relay
        ? (await import('./relay.ts')).relayOptions(relay, cert, key)
        : address
          ? {
              address,
              port: port(v['connect-port'] ?? process.env.CW_CONNECT_PORT, 4748),
              listen: v.listen ?? process.env.CW_CONNECT_LISTEN,
              cert,
              key,
            }
          : undefined,
    })
    let closing = false
    const shutdown = () => {
      if (closing) return
      closing = true
      void host.close().catch((error) => {
        console.error(error)
        process.exitCode = 1
      })
    }
    // A terminal interrupt can reach us twice, once from the foreground
    // process group and again from npm. Keep both handlers until exit.
    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)
    if (process.send && process.env.CW_DESKTOP_HOST === '1') {
      // Desktop owns only this child. Abrupt shell termination also releases the writer.
      process.once('disconnect', shutdown)
      process.once('message', (cmd) => {
        if (cmd === 'close' && process.connected) process.disconnect()
      })
      if (process.connected) process.send({ type: 'ready', url: host.url })
      else shutdown()
    }
    console.log('CogineWork  ' + host.url)
    if (host.connectUrl) console.log('Connect     ' + host.connectUrl)
    return
  }
  async function inspectLocalSkill() {
    const path = args[0]
    check(path, 'missing', '请指定包含 SKILL.md 的目录。')
    const directory = resolve(path)
    const { inspectSkill, pinnedDocument } = await import('./extensions/skill-documents.ts')
    const { readSkill } = await import('./extensions/skills.ts')
    const folder = basename(directory),
      id = v.skill ?? folder
    const file = join(directory, 'SKILL.md')
    const skill = readSkill(file, id)
    const { documents, dependencies } = inspectSkill(directory, skill.body)
    return { id, name: skill.name, documents, dependencies, folder, file, directory, pinnedDocument }
  }
  if (command === 'skill-inspect') {
    const { id, name, documents, dependencies } = await inspectLocalSkill()
    return print({ id, name, documents, dependencies })
  }
  if (command === 'method-inspect' && !existsSync(join(root, 'endpoint.json'))) {
    check(args[0], 'missing', '请指定方法目录。')
    return print({
      guide: (await import('./files/method-directory.ts')).readMethodDirectory(args[0]),
      local: '未连接主机',
    })
  }
  check(existsSync(join(root, 'endpoint.json')), 'no_host', '请先启动 cw serve，并确认 CW_HOME 一致')
  const endpoint = loadEndpoint(root)
  const client = new Client(endpoint.url, endpoint.secret)
  if (command === 'mcp' || command === 'acp') {
    const { delegation } = await import('../protocol/delegation.ts')
    const scope = delegation.parse({
      via: command,
      client: v.client ?? 'default',
      workspace: v.workspace,
    })
    if (command === 'acp') {
      check(!scope.workspace, 'unsupported', '编辑器仅能接入自己的任务')
      return (await import('./acp/index.ts')).serveAcp(client.delegate(scope), {
        agentId: v.agent ?? 'default',
        model: v.model,
        url: endpoint.url,
      })
    }
    return (await import('./outbound-mcp.ts')).serveMcp(client.delegate(scope))
  }
  if (command === 'usage') return print(await client.usage(Number(args[0] ?? 7)))
  const required =
    v.require === undefined || (command === 'revise' && v.require === 'none')
      ? undefined
      : (await import('../protocol/commands.ts')).requiredOutput.parse(v.require)
  const home = await client.home()
  const selected =
    v.skill && home.extensions.find((s) => s.source === 'skill' && s.id === v.skill && s.available)
  if (v.skill && command !== 'skill-import')
    check(selected && selected.version, 'unknown_skill', '技能不可用，请用 cw status 检查')
  const skill =
    selected && selected.version ? { id: selected.id, version: selected.version } : undefined
  const send = (action: Action) => client.dispatch(envelope(home, action, v['request-id']))
  const value = (i: number) => {
    const val = args[i]
    check(val, 'missing', '缺少参数，请查看 cw help')
    return val
  }
  async function wait(taskId: string, turnId?: string) {
    const timeout = Number(v.timeout ?? 300)
    check(Number.isFinite(timeout) && timeout > 0, 'bad_timeout', '等待时间须为正数，单位为秒')
    const end = Date.now() + timeout * 1000
    while (Date.now() < end) {
      const item = await client.item(taskId)
      let turn = turnId
        ? item.turns.find((t) => t.id === turnId)
        : (item.turns.find((t) => t.id === item.task.active) ?? item.turns.at(-1))
      // A repeated command can refer to a much older turn. Never silently report a different page.
      if (turnId && (!turn || command === 'wait')) {
        const original = await client.original(taskId, turnId)
        turn = original.turn
        item.turns = [turn]
        item.resources = original.resources
        item.artifacts = original.artifacts
        delete item.before
      }
      if (
        !turn ||
        !['running', 'queued', 'stopping'].includes(turn.status) ||
        (item.task.paused && !item.task.active)
      ) {
        if (
          turn?.status === 'waiting' ||
          turn?.status === 'queued' ||
          (turn?.outcome && ['partial', 'review', 'pending'].includes(turn.outcome.state))
        )
          process.exitCode = 3
        if (
          turn?.status === 'stopped' ||
          turn?.status === 'failed' ||
          (turn && actionStatus(turn) === 'not_applied')
        )
          process.exitCode = 1
        if (turn && (actionStatus(turn) === 'unconfirmed' || turn.outcome?.state === 'unconfirmed'))
          process.exitCode = 2
        return print(item)
      }
      await delay(250)
    }
    throw Error('等待超时，工作仍保留在主机上')
  }
  async function uploadFiles() {
    const ids = []
    for (const f of v.file ?? [])
      ids.push((await client.upload(basename(f), readFileSync(resolve(f)))).id)
    return ids
  }
  switch (command) {
    case 'watch-preview': {
      const { watch, watchLabel } = await import('../protocol/watch.ts')
      const rule = args[2] ? watch.parse(JSON.parse(args[2])) : undefined
      const rootId = value(0),
        path = value(1)
      const result = await client.previewWatch(rootId, path, rule)
      return print({
        ...result,
        label: rule && watchLabel(rule),
        source: rule && { rootId, path, whenChanged: true, watch: rule },
      })
    }
    case 'watch-save': {
      const { commandSchema } = await import('../protocol/commands.ts')
      const payload = JSON.parse(value(0))
      const action = commandSchema.parse(
        envelope(home, { ...payload, kind: 'schedule.save', sampleHash: value(1) }),
      ).action
      check(
        action.kind === 'schedule.save' && action.source?.watch && action.enabled,
        'missing_watch',
        '请提供带有观测条件的启用计划及预览摘要。',
      )
      return print(await send(action))
    }
    case 'method-inspect':
    case 'method-import': {
      const { readMethodDirectory } = await import('./files/method-directory.ts')
      const { mapping, resolveGuide } = await import('../protocol/method-guide.ts')
      const guide = readMethodDirectory(value(0))
      const choices = mapping.parse(
        v.map?.map((pair) => {
          const match = /^(skill|mcp|plugin):([a-zA-Z0-9_-]+)=([a-zA-Z0-9_-]+)$/.exec(pair)
          check(match, 'bad_mapping', '映射示例 --map mcp:team=internal')
          return { source: match[1], id: match[2], local: match[3] }
        }) ?? [],
      )
      const dependencies = resolveGuide(guide.requires, choices, home.extensions)
      if (command === 'method-inspect') return print({ guide, dependencies })
      const receipt = await send({
        kind: 'method.import',
        agentId: v.agent ?? 'default',
        guide,
        bindings: choices,
      })
      return print({ ...receipt, dependencies })
    }
    case 'method-export':
    case 'method-example': {
      const method = home.methods.find((m) => m.id === value(0))
      check(method, 'no_method', '请先通过 cw status 选择方法。')
      if (command === 'method-example') {
        const receipt = await send({
          kind: 'method.example',
          methodId: method.id,
          revision: method.revision,
          model: v.model,
        })
        return v.wait ? wait(receipt.taskId!, receipt.turnId) : print(receipt)
      }
      const { readPublicText, writeMethodDirectory } = await import('./files/method-directory.ts')
      const { toGuide } = await import('../protocol/method-guide.ts')
      check((v.file?.length ?? 0) <= 1, 'too_many', '请只选一份公开样例。')
      const file = v.file?.[0]
      if (!v.example && !v.checks && !v.needs && !file && method.guide)
        return print(
          writeMethodDirectory(
            resolve(value(1)),
            await client.methodExample(method.id, method.revision),
          ),
        )
      check(
        v.example && v.checks,
        'missing_example',
        '请用 --example 和 --checks 提供公开样例与验收条件。',
      )
      const guide = toGuide(
        method,
        {
          prompt: v.example,
          checks: v.checks,
          material: file ? { name: basename(file), text: readPublicText(file) } : undefined,
        },
        v.needs ? JSON.parse(readPublicText(v.needs)) : (method.guide?.requires ?? []),
      )
      return print(writeMethodDirectory(resolve(value(1)), guide))
    }
    case 'skill-import': {
      const { directory, id, folder, file, documents, pinnedDocument } = await inspectLocalSkill()
      const markdown = readFileSync(file, 'utf8')
      const revision = (await client.extensions()).revision
      const view = await client.manageExtensions({
        kind: 'skill',
        id,
        revision,
        markdown,
        documents: documents.map(({ path }) => ({
          path,
          text: pinnedDocument(dirname(directory), folder, documents, path),
        })),
      })
      return print(view.entries.find((d) => d.id === id && d.source === 'skill'))
    }
    case 'status':
      return print({
        name: home.name,
        url: endpoint.url,
        hostId: home.hostId,
        spaceId: home.spaceId,
        preferred: home.preferred,
        models: home.models,
        extensions: home.extensions,
        cursor: home.cursor,
      })
    case 'agents':
      return print(home.agents)
    case 'tasks':
      return print(await client.list(args.join(' ')))
    case 'sources':
      return print(await client.references(value(0)))
    case 'source': {
      const saved = await send({
        kind: 'source.read',
        taskId: value(0),
        url: value(1),
        revision: Number(v.revision ?? 0),
      })
      return print({ revision: saved.revision, snapshot: await client.snapshot(saved.entityId!) })
    }
    case 'trace':
      return print(await client.diagnostics(value(0), value(1)))
    case 'show':
      return print(await client.item(value(0)))
    case 'action': {
      const { actionSchema } = await import('../protocol/commands.ts')
      return print(await send(actionSchema.parse(JSON.parse(value(0)))))
    }
    case 'wait':
      return wait(value(0), v.turn)
    case 'rerun': {
      const receipt = await send({
        kind: 'task.rerun',
        taskId: value(0),
        turnId: value(1),
        text: value(2),
        model: v.model,
        methodId: v.method,
        required,
        skill,
        files: v.file ? await uploadFiles() : undefined,
        think: v.think,
        review: v.review,
      })
      if (v.wait) return wait(receipt.taskId!, receipt.turnId)
      return print(receipt)
    }
    case 'send': {
      check(!v['continue-from'] || v.task, 'missing_task', '续办请指定 --task')
      const files = await uploadFiles()
      check(!v.task || !v.dir?.length, 'fixed_directory', '现有任务的目录已绑定')
      const roots = []
      for (const d of v.dir ?? []) roots.push((await client.addRoot(resolve(d))).id)
      let originalId: string | undefined
      if (v.original) {
        const file = resolve(v.original)
        const folder = await client.addRoot(dirname(file))
        originalId = (await client.capture(folder.id, basename(file))).id
        files.push(originalId)
      }
      const msg = {
        originalId,
        text: args.join(' '),
        model: v.model,
        files,
        methodId: v.method,
        required,
        skill,
        think: v.think,
        review: v.review,
      }
      const receipt = await send(
        v.task
          ? { kind: 'task.send', taskId: v.task, continueFrom: v['continue-from'], ...msg }
          : { kind: 'task.start', agentId: v.agent ?? 'default', roots, ...msg },
      )
      if (v.wait) return wait(receipt.taskId!, receipt.turnId)
      return print(receipt)
    }
    case 'stop':
    case 'revise':
    case 'prepare':
    case 'method-try':
    case 'answer': {
      const item = await client.item(value(0))
      const active = item.turns.find((t) => t.id === (v.turn ?? item.task.active))
      check(active, 'no_active', '没有找到当前运行')
      const target = { taskId: item.task.id, turnId: active.id, attempt: active.attempt }
      if (command === 'stop') return print(await send({ kind: 'run.stop', ...target }))
      if (command === 'revise')
        return print(
          await send({
            kind: 'run.revise',
            ...target,
            required: v.require === 'none' ? null : required,
            revision: active.revision,
            text: v['finish-reading'] ? (args[1] ?? '') : value(1),
            finishReading: v['finish-reading'] || undefined,
            files: await uploadFiles(),
          }),
        )
      const req = active.requests.find((q) => q.id === value(1))
      check(req, 'no_request', '找不到此问题或审批')
      if (command === 'method-try') {
        check(req.methodChange && !req.answer, 'no_method', '请选择仍在等待确认的方法。')
        const receipt = await send({
          kind: 'method.try',
          ...target,
          requestId: req.id,
          revision: req.revision,
          text: value(2),
          files: await uploadFiles(),
        })
        return v.wait ? wait(receipt.taskId!, receipt.turnId) : print(receipt)
      }
      if (command === 'prepare')
        return print(
          await send({
            kind: 'request.prepare',
            ...target,
            prepareFiles: v.draft,
            requestId: req.id,
            revision: req.revision,
            text: value(2),
          }),
        )
      return print(
        await send({
          kind: 'request.respond',
          ...target,
          requestId: req.id,
          revision: req.revision,
          answer: value(2),
        }),
      )
    }
    case 'fork':
      return print(
        await send({
          kind: 'task.branch',
          taskId: value(0),
          fromTurn: v.turn,
          mode: v.aside ? 'aside' : 'fork',
        }),
      )
    case 'followups':
      return print((await client.item(value(0))).followUps ?? [])
    case 'followup': {
      const operation = value(3)
      check(
        operation === 'check' ||
          operation === 'pause' ||
          operation === 'resume' ||
          operation === 'continue' ||
          operation === 'finish' ||
          operation === 'dismiss',
        'bad_operation',
        '请指定续办操作',
      )
      return print(
        await send({
          kind: 'followup.update',
          taskId: value(0),
          id: value(1),
          revision: Number(value(2)),
          operation,
        }),
      )
    }
    case 'event': {
      const type = value(5)
      check(
        type === 'record.changed' || type === 'connector.online',
        'bad_event',
        '请选择原单更新或连接恢复事件。',
      )
      return print(
        await send({
          kind: 'followup.event',
          taskId: value(0),
          id: value(1),
          server: value(2),
          subject: value(3),
          version: Number(value(4)),
          type,
        }),
      )
    }
    case 'review-retry': {
      const receipt = await send({ kind: 'review.retry', taskId: value(0), turnId: value(1) })
      return v.wait ? wait(receipt.taskId!, receipt.turnId) : print(receipt)
    }
    case 'original-accept':
      return print(
        await send({
          kind: 'original.accept',
          taskId: value(0),
          turnId: value(1),
          sourceId: value(2),
          version: Number(value(3)),
        }),
      )
    case 'original-diff':
      return print(await client.previewOriginal(value(0), value(1), value(2)))
    case 'original-group': {
      const operation = value(2)
      check(
        (operation === 'apply' || operation === 'undo') && args.length >= 7 && args.length % 2 === 1,
        'missing',
        '请指定 apply 或 undo 和至少两对原件编号与预览凭据。',
      )
      const members = Array.from({ length: (args.length - 3) / 2 }, (_, i) => ({
        sourceId: value(3 + i * 2),
        preview: value(4 + i * 2),
      }))
      const receipt = await send({
        kind: 'original.commitGroup',
        taskId: value(0),
        turnId: value(1),
        operation,
        members,
      })
      const results = await Promise.all(receipt.publicationIds!.map((id) => client.publication(id)))
      if (results.some((r) => r.current !== 'matching' || !['saved', 'same'].includes(r.record.state)))
        process.exitCode = 1
      return print(results)
    }
    case 'original-apply': {
      const receipt = await send({
        kind: 'original.commit',
        taskId: value(0),
        turnId: value(1),
        sourceId: value(2),
        preview: value(3),
      })
      const result = await client.publication(receipt.publicationId!)
      if (result.current !== 'matching' || !['saved', 'same'].includes(result.record.state))
        process.exitCode = 1
      return print(result)
    }
    case 'recall': {
      const { publicationId } = await send({
        kind: 'artifact.recall',
        taskId: value(0),
        publicationId: value(1),
        preview: value(2),
      })
      const result = await client.publication(publicationId!)
      if (result.record.recall?.state !== 'stored') process.exitCode = 1
      return print(result)
    }
    case 'check-file':
      return print(await client.publication(value(0)))
    case 'publish': {
      const name = value(4)
      const folder = await client.addRoot(resolve(value(3)))
      const { publicationId } = await send({
        kind: 'artifact.publish',
        taskId: value(0),
        artifactId: value(1),
        version: Number(value(2)),
        rootId: folder.id,
        path: name,
      })
      const status = await client.publication(publicationId!)
      if (status.current !== 'matching') process.exitCode = 1
      return print(status)
    }
    case 'root':
      return print(await client.addRoot(resolve(value(0))))
    case 'bundle': {
      const dest = resolve(value(2))
      writeFileSync(dest, await client.downloadBundle(value(0), Number(value(1))), {
        flag: 'wx',
        mode: 0o600,
      })
      return console.log(dest)
    }
    case 'download': {
      const dest = resolve(value(1))
      writeFileSync(dest, await client.download(value(0)), { flag: 'wx', mode: 0o600 })
      return console.log(dest)
    }
    case 'check-connect': {
      const route = await client.checkConnect()
      if (!route.ok) process.exitCode = 1
      return print(route)
    }
    case 'devices':
      return print(await client.connections())
    case 'invite':
      return print(await client.manage({ kind: 'invite', access: v.view ? 'view' : 'control' }))
    case 'approve':
      return print(
        await client.manage({
          kind: 'approve',
          deviceId: value(0),
          access: v.view ? 'view' : 'control',
        }),
      )
    case 'device-approval': {
      const id = value(0),
        server = value(1),
        tool = value(2),
        mode = value(3)
      check(mode === 'grant' || mode === 'remove', 'bad_mode', '请选择 grant 或 remove')
      const device = (await client.connections()).devices.find((d) => d.id === id)
      check(
        device?.state === 'active' && device.access === 'control',
        'missing',
        '请选择已连接的控制设备。',
      )
      const { availableOperations, sameOperation } = await import('../protocol/decisions.ts')
      const active = availableOperations(home.extensions)
      const scopes = (device.approvals ?? []).filter(
        (g) => (g.server !== server || g.tool !== tool) && active.some((x) => sameOperation(x, g)),
      )
      if (mode === 'grant') {
        const grant = active.find((x) => x.server === server && x.tool === tool)
        check(grant, 'invalid_tool', '请选择已启用的连接器写入操作。')
        scopes.push(grant)
      }
      return print(
        await client.manage({
          kind: 'approvals',
          deviceId: id,
          expected: { state: 'active', label: device.label },
          scopes,
          revision: device.approvalRevision ?? 0,
        }),
      )
    }
    case 'rename-device': {
      const deviceId = value(0),
        label = value(1)
      const current = (await client.connections()).devices.find(
        (d) => d.id === deviceId && d.state === 'active',
      )
      check(current, 'missing_device', '请用 cw devices 核对已配对设备的完整编号')
      return print(
        await client.manage({
          kind: 'rename',
          deviceId,
          label,
          expected: { state: 'active', label: current.label },
        }),
      )
    }
    case 'revoke':
      return print(await client.manage({ kind: 'revoke', deviceId: value(0) }))
    case 'pause':
    case 'resume':
      return print(await client.manage({ kind: 'pause', paused: command === 'pause' }))
    default:
      throw Error('未知命令，请查看 cw help')
  }
}

main(process.argv.slice(2)).catch((error) => {
  const offline =
    error instanceof TypeError &&
    error.cause instanceof Error &&
    (error.cause as NodeJS.ErrnoException).code === 'ECONNREFUSED'
  const detail = offline
    ? '当前主机未运行或已断开。请在同一数据目录重启 cw serve，再重试命令。'
    : error instanceof Error
      ? error.message
      : '无法启动 CogineWork'
  if (process.connected && process.send && process.env.CW_DESKTOP_HOST === '1') {
    process.send({ type: 'failure', message: detail, code: (error as NodeJS.ErrnoException)?.code })
    process.disconnect()
  } else console.error(detail)
  process.exitCode = 1
})
