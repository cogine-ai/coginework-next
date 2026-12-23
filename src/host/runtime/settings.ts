import { saveConfig } from '../config-file.ts'
import { z } from 'zod'
import { join } from 'node:path'
import { readFileSync, lstatSync } from 'node:fs'
import { savedModel, changeModels, discovery, type ModelSettings } from '../../protocol/models.ts'
import { check, WorkError } from '../errors.ts'
import { key, type Store } from '../store.ts'
import { compatible, catalogFor, ollama, localTools, resolveModel, type Catalog } from './models.ts'

const fileSchema = z.strictObject({
  version: z.literal(1),
  revision: z.int().nonnegative(),
  preferred: z.string().max(180).optional(),
  connections: z.array(savedModel).max(32),
})
type Saved = z.infer<typeof fileSchema>
function asProvider(record: Saved['connections'][number]) {
  return compatible({
    ...record,
    key: record.apiKey,
    models: [{ id: record.model, vision: record.vision, window: record.window }],
  })
}

export async function listModels(raw: unknown) {
  const { baseUrl, apiKey } = discovery.parse(raw)
  // Only probe the endpoint explicitly supplied by the owner. No redirect or reuse of a saved key.
  const res = await fetch(baseUrl + '/models', {
    redirect: 'error',
    signal: AbortSignal.timeout(5500),
    headers: apiKey ? { authorization: 'Bearer ' + apiKey } : {},
  }).catch(() => {
    throw new WorkError('model_service', '无法连接模型服务，请核对地址和网络')
  })
  if (!res.ok || !res.body) {
    await res.body?.cancel()
    throw new WorkError(
      'model_service',
      [401, 403].includes(res.status)
        ? '服务没有接受密钥，请检查权限'
        : '服务未返回模型列表，可以手动填写模型 ID',
    )
  }
  const reader = res.body.getReader()
  const data: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      check(size <= 4 * 1024 * 1024, 'too_large', '模型列表过大，请手动填写模型 ID')
      data.push(value)
    }
    const body = z
      .object({ data: z.array(z.object({ id: z.string().min(1).max(120) })) })
      .parse(JSON.parse(Buffer.concat(data).toString('utf8')))
    const ids = [...new Set(body.data.map((m) => m.id))].sort()
    check(ids.length, 'empty', '请手动填写模型 ID')
    return ids
  } catch {
    throw new WorkError('model_list', '未能读取模型列表，可以手动填写模型 ID')
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Pi retains the same MutableModels across updates. Every newly connected model
// gets a permanent provider ID, even if two services both advertise "default".
export function modelSettings(db: Store, catalog: Catalog, env: NodeJS.ProcessEnv = process.env) {
  const file = join(db.root, 'models.json')
  const registry = catalog.models
  const fallback = catalog.preferred
  let saved: Saved = { version: 1, revision: 0, connections: [] }
  let disabled = env.CW_OFFLINE === '1' ? '当前主机处于离线模式，模型服务已停用。' : undefined
  const localDiscovery = !disabled && env.CW_OLLAMA !== '0'
  function apply() {
    const next = catalogFor(
      registry,
      saved.preferred ?? (fallback === localTools && !env.CW_DEFAULT_MODEL ? undefined : fallback),
    )
    catalog.list = next.list
    catalog.preferred = next.preferred
  }
  if (!disabled) {
    try {
      const info = lstatSync(file, { throwIfNoEntry: false })
      if (info) {
        check(info.isFile() && info.size < 1024 * 1024, 'config', '无效的模型设置文件')
        const data = fileSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
        const providers = data.connections.map(asProvider)
        for (const provider of providers) registry.setProvider(provider)
        saved = data
        apply()
      }
    } catch {
      disabled = '无法读取本机 models.json，请核对文件后重启。已有文件不会被覆盖。'
    }
  }
  function view(): ModelSettings {
    return {
      revision: saved.revision,
      list: catalog.list,
      preferred: catalog.preferred,
      connections: saved.connections.map(({ apiKey, ...settings }) => ({
        ...settings,
        hasKey: !!apiKey,
      })),
      disabled,
      localDiscovery: !disabled && localDiscovery,
    }
  }
  function checkEnabled() {
    check(!disabled, 'models_locked', disabled ?? '暂不可用')
  }
  function idle(id: string) {
    const row = db.sql
      .prepare(
        `SELECT 1 FROM items WHERE bucket='turns' AND state IN ('running','waiting','stopping','queued') AND instr(json_extract(body,'$.model'),?)=1 LIMIT 1`,
      )
      .get(id + '/')
    check(!row, 'busy', '这个服务还有工作正在进行或排队，请结束后再试')
  }
  function notify() {
    apply()
    db.publish({ type: 'reset', cursor: db.cursor })
    return view()
  }
  return {
    view,
    probe(raw: unknown) {
      checkEnabled()
      return listModels(raw)
    },
    async change(raw: unknown) {
      checkEnabled()
      const a = changeModels.parse(raw)
      const current = () =>
        check(saved.revision === a.revision, 'conflict', '模型设置已更新，请重新打开设置')
      current()
      const next = { ...saved, revision: saved.revision + 1, connections: [...saved.connections] }
      let replace: ReturnType<typeof compatible> | undefined
      let remove: string | undefined
      if (a.kind === 'refresh') {
        check(localDiscovery, 'disabled', '已通过主机设置关闭本地发现')
        const result = await ollama().catch(() => undefined)
        current()
        check(result, 'not_found', '没有找到可用的本地模型，请确认 Ollama 已运行并已安装模型')
        idle('ollama')
        replace = compatible(result)
      } else if (a.kind === 'prefer') {
        next.preferred = resolveModel(catalog, a.model).id
      } else if (a.kind === 'add') {
        const { kind: _, revision: __, prefer, ...fields } = a
        const record = savedModel.parse({ ...fields, id: 'endpoint-' + key() })
        check(
          !next.connections.some((c) => c.baseUrl === record.baseUrl && c.model === record.model),
          'duplicate',
          '这个地址和模型已经添加，可以直接选用',
        )
        check(next.connections.length < 32, 'limit', '请先移除暂时不用的连接')
        next.connections.push(record)
        replace = asProvider(record)
        if (prefer) next.preferred = record.id + '/' + record.model
      } else {
        const record = next.connections.find((c) => c.id === a.id)
        check(record, 'missing', '未找到此连接')
        idle(record.id)
        const id = record.id + '/' + record.model
        if (a.kind === 'key') {
          const updated = { ...record, apiKey: a.apiKey || undefined }
          next.connections = next.connections.map((c) => (c.id === record.id ? updated : c))
          replace = asProvider(updated)
        } else {
          next.connections = next.connections.filter((c) => c.id !== record.id)
          if (next.preferred === id) next.preferred = localTools
          remove = record.id
        }
      }
      saveConfig(file, next)
      saved = next
      if (remove) registry.deleteProvider(remove)
      if (replace) registry.setProvider(replace)
      return notify()
    },
  }
}
