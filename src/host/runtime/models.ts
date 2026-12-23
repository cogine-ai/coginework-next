import { createModels, createProvider, type MutableModels } from '@earendil-works/pi-ai/models'
import type { Model } from '@earendil-works/pi-ai'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { z } from 'zod'
import type { ModelInfo } from '../../protocol/views.ts'
import { check } from '../errors.ts'

export const localTools = 'workbench'
export const toolsModel: ModelInfo = {
  id: localTools,
  name: '本地工具',
  provider: '无需模型',
  vision: false,
  local: true,
}

export type Catalog = { models: MutableModels; list: ModelInfo[]; preferred: string }
export function resolveModel(catalog: Catalog, name: string) {
  const info = catalog.list.find((item) => item.id === name)
  check(info, 'model_missing', `模型 ${name} 当前不可用，请重新选择`, 422)
  return info
}
export function modelRef(name: string) {
  const separator = name.indexOf('/')
  check(separator > 0, 'invalid_model', '缺少模型服务', 422)
  return { provider: name.slice(0, separator), modelId: name.slice(separator + 1) }
}

const tags = z.object({
  models: z.array(
    z.object({
      name: z.string(),
      remote_host: z.string().optional(),
      remote_model: z.string().optional(),
    }),
  ),
})
const description = z.object({
  capabilities: z.array(z.string()).default([]),
  remote_host: z.string().optional(),
})

type Endpoint = {
  id: string
  name: string
  baseUrl: string
  key?: string
  models: { id: string; vision: boolean; window: number }[]
}

export function compatible({ id, name, baseUrl, key, models }: Endpoint) {
  return createProvider({
    id,
    name,
    baseUrl,
    auth: { apiKey: { name, resolve: async () => ({ auth: { apiKey: key || 'unused' } }) } },
    api: openAICompletionsApi(),
    models: models.map((entry): Model<'openai-completions'> => ({
      id: entry.id,
      name: entry.id,
      api: 'openai-completions',
      provider: id,
      baseUrl,
      reasoning: false,
      input: entry.vision ? ['text', 'image'] : ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: entry.window,
      maxTokens: Math.min(8192, Math.floor(entry.window / 3)),
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        maxTokensField: 'max_tokens',
        supportsStrictMode: false,
      },
    })),
  })
}

/** Discover only an existing loopback Ollama daemon. Never pull models or activate a cloud alias. */
export async function ollama(): Promise<Endpoint | undefined> {
  const root = 'http://127.0.0.1:11434'
  const signal = AbortSignal.timeout(650)
  const res = await fetch(root + '/api/tags', { signal, redirect: 'error' })
  if (!res.ok) return
  const entries = tags
    .parse(await res.json())
    .models.filter((row) => !row.remote_host && !row.remote_model && !/cloud|embed/i.test(row.name))
    .slice(0, 8)
  const models = (
    await Promise.all(
      entries.map(async ({ name }) => {
        try {
          const detail = await fetch(root + '/api/show', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model: name }),
            signal,
            redirect: 'error',
          })
          const info = description.parse(await detail.json())
          if (!info.remote_host && info.capabilities.includes('completion')) {
            return { id: name, vision: info.capabilities.includes('vision'), window: 32768 }
          }
        } catch {
          /* One unavailable model must not hide its peers. */
        }
      }),
    )
  ).filter((entry) => entry !== undefined)
  if (models.length) return { id: 'ollama', name: 'Ollama', baseUrl: root + '/v1', models }
}

export function catalogFor(models: MutableModels, defaultModel?: string): Catalog {
  const list: ModelInfo[] = models.getModels().map((m) => ({
    id: m.provider + '/' + m.id,
    name: m.name,
    provider: models.getProvider(m.provider)?.name ?? m.provider,
    local:
      m.provider === 'ollama' ||
      /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(m.baseUrl),
    vision: m.input.includes('image'),
  }))
  const preferred = defaultModel
    ? list.some((m) => m.id === defaultModel)
      ? defaultModel
      : localTools
    : (list.find((m) => m.id.startsWith('ollama/'))?.id ?? localTools)
  list.push(toolsModel)
  return { models, list, preferred }
}

export async function discoverModels(env: NodeJS.ProcessEnv = process.env): Promise<Catalog> {
  const models = createModels()
  if (env.CW_OFFLINE === '1') return catalogFor(models)
  const found = env.CW_OLLAMA === '0' ? undefined : await ollama().catch(() => undefined)
  if (found) models.setProvider(compatible(found))
  if (env.CW_MODEL && env.CW_BASE_URL) {
    const url = new URL(env.CW_BASE_URL)
    check(
      ['https:', 'http:'].includes(url.protocol) &&
        !url.password &&
        !url.username &&
        !url.search &&
        !url.hash,
      'bad_config',
      '请检查 CW_BASE_URL',
    )
    const window = z.coerce
      .number()
      .int()
      .min(8192)
      .max(2000000)
      .parse(env.CW_CONTEXT ?? 65536)
    models.setProvider(
      compatible({
        id: 'custom',
        name: 'OpenAI 兼容',
        baseUrl: url.href.replace(/\/$/, ''),
        key: env.CW_API_KEY,
        models: env.CW_MODEL.split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((id) => ({ id, window, vision: env.CW_VISION === '1' })),
      }),
    )
  }
  // Cloud keys must be explicitly enabled. The public catalog contains only model metadata.
  const providers = new Set(env.CW_PROVIDERS?.split(',').map((s) => s.trim()))
  if (providers.has('openai') && env.OPENAI_API_KEY)
    models.setProvider((await import('@earendil-works/pi-ai/providers/openai')).openaiProvider())
  if (providers.has('anthropic') && env.ANTHROPIC_API_KEY)
    models.setProvider((await import('@earendil-works/pi-ai/providers/anthropic')).anthropicProvider())
  return catalogFor(
    models,
    env.CW_DEFAULT_MODEL ??
      (env.CW_MODEL && env.CW_BASE_URL ? 'custom/' + env.CW_MODEL.split(',')[0]!.trim() : undefined),
  )
}
