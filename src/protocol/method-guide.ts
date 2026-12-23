import { z } from './schema.ts'
import { analysis } from './analysis.ts'
import { shortcuts } from './shortcuts.ts'
import type { Extension, Method } from './views.ts'

const ref = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const short = z.string().trim().min(1).max(160)
export const need = z.strictObject({
  source: z.enum(['skill', 'mcp', 'plugin', 'builtin']),
  id: ref,
  purpose: short,
  version: z
    .string()
    .regex(/^[a-zA-Z0-9_.+-]{1,96}$/)
    .optional(),
  tools: z.array(short).max(16).optional(),
  optional: z.boolean().optional(),
})
export type Need = z.infer<typeof need>
export const binding = z.strictObject({
  source: need.shape.source,
  id: ref,
  local: ref,
  version: z.string().max(96).optional(),
})
export type Binding = z.infer<typeof binding>
const sampleName = z
  .string()
  .max(105)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.-]*\.(csv|tsv|txt|md|json)$/iu)
  .refine(
    (n) => new TextEncoder().encode(n).length <= 200 && !/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(n),
  )
export const example = z.strictObject({
  prompt: z.string().trim().min(1).max(3000),
  checks: z.string().trim().min(1).max(3000),
  material: z.strictObject({ name: sampleName, text: z.string().min(1).max(24000) }).optional(),
  // Assertions belong to the public example and are never instructions
  // for a real run on somebody else's material.
  verify: z
    .strictObject({
      file: z
        .string()
        .regex(/^[a-z0-9]{1,10}$/i)
        .optional(),
      table: z
        .array(z.array(z.string().max(180)).min(1).max(18))
        .min(1)
        .max(100)
        .optional(),
      replyIncludes: z.array(short).max(10).optional(),
      replyExcludes: z.array(short).max(10).optional(),
    })
    .optional(),
})
export const guide = z
  .strictObject({
    format: z.literal(1),
    name: z.string().trim().min(1).max(128),
    description: z.string().max(600),
    instructions: z.string().trim().min(1).max(32000),
    revision: z.int().positive(),
    shortcut: z.enum(shortcuts).optional(),
    recipe: analysis.omit({ sheet: true }).optional(),
    requires: z.array(need).max(16),
    example,
  })
  .superRefine((g, ctx) => {
    const problem = (message: string) => ctx.addIssue({ code: 'custom', message })
    if (g.example.material?.name.toLowerCase() === 'request.txt')
      problem('request.txt 是示例要求，请换一个材料名。')
    if (
      g.recipe &&
      (g.shortcut || !g.example.material || !/\.(csv|tsv)$/i.test(g.example.material.name))
    )
      problem('统计方法需要单独提供公开 CSV 或 TSV 样例。')
    if (g.shortcut === '提醒') problem('请把提醒写成普通说明，分享的试用不创建计划。')
    if ((g.recipe || g.shortcut) && g.requires.some((n) => n.source !== 'builtin' && !n.optional))
      problem('离线做法只能把外部扩展列为可选。')
    if (new Set(g.requires.map(needKey)).size !== g.requires.length) problem('请合并重复的依赖。')
    if (g.requires.filter((n) => n.source === 'skill' && !n.optional).length > 1)
      problem('请选择一个主技能，其余设为可选参考。')
    for (const n of g.requires)
      if (n.version && ['mcp', 'builtin'].includes(n.source))
        problem('请只给技能或插件设置版本，连接器配置留在本机。')
    if (looksPrivate(JSON.stringify(g)))
      problem('疑似包含本机路径、密钥或连接信息，请换成公开样例并移除私有信息。')
  })
export type Guide = z.infer<typeof guide>
export type Example = Guide['example']
export type MethodGuide = { requires: Need[]; bindings: Binding[]; exampleId: string; from: number }
export const mapping = z.array(binding).max(16)
export function needKey(n: Pick<Need, 'source' | 'id'>) {
  return n.source + ':' + n.id
}
function looksPrivate(text: string) {
  return /(?:\u0000|\\u0000|\/(?:Users|private|home|Volumes|var|tmp|etc|root)\/|[A-Z]:\\\\|~\/|(?:https?|wss?):(?:\\?\/){2}(?:localhost|127\.0\.0\.1|[^/\s"']+@)|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+\S{8}|\b(?:sk-|ghp_|github_pat_|xox[bp]-)[\w-]{10}|(?:api[_-]?key|password|access[_-]?token|secret)\\?"?\s*[:=]\s*\\?"?[\w.-]{5})/iu.test(
    text,
  )
}
// Copy by allowlist. Never serialize a Method, an extension entry or a turn.
export function toGuide(m: Method, sample: Example, requires: Need[]): Guide {
  return guide.parse({
    format: 1,
    name: m.name,
    revision: m.revision,
    description: m.description,
    instructions: m.instructions,
    shortcut: m.shortcut,
    recipe: m.recipe,
    requires,
    example: sample,
  })
}
const builtin = new Set([
  'read_material',
  'write_document',
  'edit_document',
  'analyze_table',
  'select_rows',
  'calculate',
  'try_page',
  'compare_lists',
  'summarize_table',
  'create_poster',
  'fill_pdf',
])
export function resolveGuide(needs: Need[], choices: Binding[], entries: Extension[]) {
  return needs.map((n) => {
    const mapped = choices.find((x) => needKey(x) === needKey(n))
    const local = mapped?.local ?? n.id
    const matched = entries.find((e) => e.id === local && e.source === n.source)
    const missing = n.tools?.filter((t) => !matched?.tools?.includes(t)) ?? []
    const reason =
      n.source === 'builtin'
        ? local === n.id && builtin.has(local)
          ? ''
          : '未提供此内置工具'
        : !matched?.available || matched.temporary?.active === false
          ? '本机尚未接入或启用'
          : (n.version && matched.version !== n.version) ||
              (mapped?.version && matched.version !== mapped.version)
            ? '版本已不同，请重新核对'
            : missing.length
              ? '缺少工具 ' + missing.join('、')
              : ''
    const selection: Binding = { id: n.id, source: n.source, local, version: matched?.version }
    return { need: n, selection, reason }
  })
}
export function guideFiles(value: Guide) {
  const {
    instructions,
    example: { material, prompt, checks, verify },
    ...meta
  } = guide.parse(value)
  const files: Record<string, string> = {
    'method.json': JSON.stringify({ ...meta, material: material?.name, verify }, null, 2) + '\n',
    'METHOD.md': instructions + '\n',
    'CHECKS.md': checks + '\n',
    'example/request.txt': prompt + '\n',
  }
  if (material) files['example/' + material.name] = material.text
  return files
}
function manifest(body: string) {
  const { material, verify, ...metadata } = JSON.parse(body)
  if (material !== undefined) sampleName.parse(material)
  return { material, verify, metadata }
}
export function guideSources(body: string) {
  const { material } = manifest(body)
  return [
    'METHOD.md',
    'CHECKS.md',
    'example/request.txt',
    ...(material === undefined ? [] : ['example/' + material]),
  ]
}
export function decodeGuide(get: (name: string) => string) {
  const { material, verify, metadata } = manifest(get('method.json'))
  return guide.parse({
    ...metadata,
    instructions: get('METHOD.md'),
    example: {
      prompt: get('example/request.txt'),
      checks: get('CHECKS.md'),
      verify,
      material:
        material === undefined ? undefined : { name: material, text: get('example/' + material) },
    },
  })
}
