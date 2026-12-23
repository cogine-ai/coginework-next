import { readFileSync, statSync } from 'node:fs'
import { resolve, basename, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable'
import * as schema from '@earendil-works/pi-schema'
import type { Extension } from '../../protocol/views.ts'
import { check, WorkError } from '../errors.ts'
import { digest, stable } from '../store.ts'
import { output } from '../runtime/hooks.ts'

/** Trusted native JS executes as the host. Loading is explicit and limited to the startup CLI. */
const kit = { defineTool, schema, output }
export type PluginFactory = (api: typeof kit) => {
  api: 1
  id: string
  version: string
  description: string
  effect: 'read'
  tools: ToolRegistration[]
}
const manifest = z.strictObject({
  api: z.literal(1),
  id: z.string().regex(/^[a-z][a-z0-9_]{0,17}$/),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i)
    .max(64),
  description: z.string().trim().min(1).max(300),
  effect: z.literal('read'),
  tools: z
    .array(
      z.custom<ToolRegistration>((v) => {
        if (!v || typeof v !== 'object') return false
        const t = v as ToolRegistration
        return (
          /^[a-z][a-z0-9_]{0,26}$/.test(t.name) &&
          typeof t.execute === 'function' &&
          typeof t.description === 'string' &&
          t.description.length > 0 &&
          t.description.length <= 1200 &&
          t.replay === 'safe' &&
          t.parameters &&
          'type' in t.parameters &&
          t.parameters.type === 'object'
        )
      }),
    )
    .min(1)
    .max(32),
})
async function install(path: string) {
  const file = resolve(path)
  check(
    extname(file) === '.mjs' && statSync(file).isFile(),
    'plugin_path',
    '请选择可信的 .mjs 入口文件',
  )
  const source = digest(readFileSync(file))
  const url = pathToFileURL(file)
  url.searchParams.set('revision', source)
  const module = await import(url.href)
  check(typeof module.default === 'function', 'plugin_entry', '缺少默认导出函数')
  const parsed = manifest.safeParse(await module.default(kit))
  check(parsed.success, 'plugin_version', '请使用接口 v1 和可安全重试的只读工具')
  const { id, tools, description, version } = parsed.data
  check(
    new Set(tools.map((t) => t.name)).size === tools.length,
    'duplicate_tool',
    '同一插件里的工具名不能重复',
  )
  const stamp = digest(
    stable([source, version, tools.map((t) => [t.name, t.description, t.parameters])]),
  ).slice(0, 12)
  const registered = tools.map((t) => {
    schema.compile(t.parameters)
    return {
      ...t,
      name: `cw_${id}_${t.name}_${stamp}`,
      deferred: true,
      callers: ['model'],
    } satisfies ToolRegistration
  })
  return { id, version, description, registered, names: tools.map((t) => t.name) }
}
export async function plugins(paths: readonly string[]) {
  const entries: Extension[] = []
  const packs = new Map<string, Awaited<ReturnType<typeof install>>>()
  const tools: ToolRegistration[] = []
  for (const [i, path] of paths.entries()) {
    try {
      const pack = await install(path)
      check(!packs.has(pack.id), 'conflict', '已有同名插件')
      packs.set(pack.id, pack)
      tools.push(...pack.registered)
      entries.push({
        id: pack.id,
        name: pack.id + ' · ' + pack.version,
        source: 'plugin',
        available: true,
        version: pack.version,
        tools: pack.names,
        detail: pack.description,
      })
    } catch (e) {
      entries.push({
        id: 'invalid-' + i,
        name: basename(path),
        source: 'plugin',
        available: false,
        detail: e instanceof WorkError ? e.message : '加载失败，请检查入口与依赖',
      })
    }
  }
  if (packs.size)
    tools.push(
      defineTool({
        name: 'load_plugin',
        description: '按清单中的插件 id 加载本次工作需要的只读工具，之后可以按工具参数直接调用。',
        parameters: schema.obj({ id: schema.str() }),
        replay: 'safe',
        async execute({ id }) {
          const pack = packs.get(id)
          check(pack, 'missing_plugin', '未找到已启用的插件')
          const addTools = pack.registered.map((t) => t.name)
          return { ...output('已加载 ' + addTools.join('、')), control: { addTools } }
        },
      }),
    )
  return {
    entries,
    tools,
    instructions: [...packs.values()].map((p) => `插件 ${p.id}：${p.description}`).join('\n'),
  }
}
