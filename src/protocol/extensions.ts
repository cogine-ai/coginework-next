import { documentLimit, documentPath, perDocument } from './skill-files.ts'
import { z } from './schema.ts'
import type { Extension } from './views.ts'

const envName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,42}$/)
const skillId = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/)
const tool = z.string().min(1).max(256)
const field = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[^.\s]+(?:\.[^.\s]+)*$/)
const operand = z.union([
  z.strictObject({ argument: field }),
  z.strictObject({ value: z.union([z.number(), z.string().max(160), z.boolean()]) }),
  z.strictObject({
    read: tool,
    field,
    select: z.strictObject({ rows: field, key: field, argument: field }).optional(),
  }),
])
const label = z.string().trim().min(1).max(80)
export const writeChecks = z
  .array(
    z.union([
      z.strictObject({
        tool,
        label,
        unit: z.string().max(20).optional(),
        left: operand,
        op: z.enum(['eq', 'gte', 'lte']),
        right: operand,
      }),
      z.strictObject({
        tool,
        label,
        after: z.literal(true),
        op: z.literal('eq'),
        left: z.strictObject({ read: tool, field }),
        right: operand,
      }),
    ]),
  )
  .max(32)
export type WriteOperand = z.infer<typeof operand>
const keys = z
  .array(field)
  .min(1)
  .max(6)
  .refine((v) => new Set(v).size === v.length)
const operation = z.strictObject({
  tool,
  keys,
  requires: z.strictObject({ tool, keys }).optional(),
})
const codes = z
  .array(z.union([z.string().min(1).max(160), z.boolean(), z.number()]))
  .min(1)
  .max(24)
const receiptRule = z
  .strictObject({
    tool,
    field,
    confirmed: codes,
    rejected: codes.optional(),
    queued: codes.optional(),
    reconnect: codes.optional(),
  })
  .refine((r) => {
    const values = [...r.confirmed, ...(r.rejected ?? []), ...(r.queued ?? []), ...(r.reconnect ?? [])]
    return new Set(values).size === values.length
  }, '同一个回执值只能有一种含义。')
export type ReceiptRule = z.infer<typeof receiptRule>
const common = {
  receipts: z.array(receiptRule).max(64).optional(),
  id,
  enabled: z.boolean().default(false),
  description: z.string().max(500),
  allow: z.array(tool).max(64),
  readOnly: z.array(tool).max(64).default([]),
  checks: writeChecks.optional(),
  operations: z.array(operation).max(64).optional(),
  timeoutMs: z.number().int().min(300).max(180000).default(30000),
}
const credential = z
  .string()
  .min(1)
  .max(16384)
  .regex(/^[\x21-\x7e]+$/)
const endpoint = z
  .discriminatedUnion('transport', [
    z.strictObject({
      ...common,
      transport: z.literal('stdio'),
      command: z.string().trim().min(1).max(2048),
      args: z.array(z.string().max(8192)).max(128).default([]),
      env: z.array(envName).max(64).default([]),
    }),
    z.strictObject({
      ...common,
      transport: z.literal('http'),
      url: z
        .url({ protocol: /^https?$/ })
        .max(4096)
        .refine((u) => {
          const a = new URL(u)
          return !a.username && !a.password && !a.hash
        }),
      tokenEnv: envName.optional(),
      temporary: z.literal(true).optional(),
    }),
  ])
  .refine((c) => c.transport !== 'http' || !c.temporary || !c.tokenEnv)
export const mcpConfig = endpoint
  .refine((c) => c.allow.length > 0 && c.readOnly.every((t) => c.allow.includes(t)))
  .refine(
    (c) =>
      c.checks?.every(
        (rule) =>
          c.allow.includes(rule.tool) &&
          !c.readOnly.includes(rule.tool) &&
          [rule.left, rule.right].every((side) => !('read' in side) || c.readOnly.includes(side.read)),
      ) ?? true,
    '写入检查只能用于选中的写工具，引用的工具必须已启用并标为只读。',
  )
  .refine(
    (c) =>
      c.checks?.every(
        (rule) =>
          !('after' in rule) ||
          c.checks!.every(
            (other) =>
              other.tool !== rule.tool || !('after' in other) || other.left.read === rule.left.read,
          ),
      ) ?? true,
    '同一操作的结果必须从同一项只读查询中核对。',
  )
  .refine(
    (c) =>
      !c.receipts ||
      (new Set(c.receipts.map((r) => r.tool)).size === c.receipts.length &&
        c.receipts.every((r) => c.allow.includes(r.tool) && !c.readOnly.includes(r.tool))),
    '回执规则必须引用已选写工具，每个工具只填一次。',
  )
  .refine((c) => {
    const seen = new Map<string, number>()
    for (const rule of c.operations ?? []) {
      if (!c.allow.includes(rule.tool) || c.readOnly.includes(rule.tool) || seen.has(rule.tool))
        return false
      if (rule.requires && seen.get(rule.requires.tool) !== rule.requires.keys.length) return false
      seen.set(rule.tool, rule.keys.length)
    }
    return true
  }, '每项写操作只能声明一次。依赖请引用前面已声明的写操作，按相同顺序提供对应键。')
export type Connector = z.infer<typeof mcpConfig>
export const extensionConfig = z
  .strictObject({
    version: z.literal(1),
    mcp: z.array(mcpConfig).max(40).default([]),
    disabledSkills: z.array(skillId).default([]),
  })
  .refine((c) => new Set(c.mcp.map((s) => s.id)).size === c.mcp.length)
const revision = z.string().regex(/^[0-9a-f]{16}$/)
export const skillRef = z.strictObject({ id: skillId, version: revision })
export type SkillRef = z.infer<typeof skillRef>
export const extensionAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('reload') }),
  z.strictObject({
    kind: z.literal('skill'),
    revision,
    id: skillId,
    markdown: z.string().min(1).max(128000),
    documents: z
      .array(
        z.strictObject({
          path: z.string().refine(documentPath),
          text: z.string().max(Math.ceil(perDocument / 3) * 4),
        }),
      )
      .max(documentLimit)
      .optional(),
  }),
  z.strictObject({
    kind: z.literal('connector'),
    revision,
    config: mcpConfig,
    credential: credential.optional(),
  }),
  z.strictObject({ kind: z.literal('probe'), config: endpoint, credential: credential.optional() }),
  z.strictObject({ kind: z.literal('credential'), revision, id, credential: credential.nullable() }),
  z.strictObject({ kind: z.literal('list'), id }),
  z.strictObject({
    kind: z.literal('toggle'),
    revision,
    source: z.enum(['mcp', 'skill']),
    id: skillId,
    enabled: z.boolean(),
  }),
  z.strictObject({ kind: z.literal('remove'), revision, id }),
])
export type ExtensionAction = z.infer<typeof extensionAction>
export type ToolsView = {
  inputs?: string[]
  outputs?: string[]
  name: string
  description?: string
  readOnly: boolean
  version: string
  checks?: string[]
  receipt?: ReceiptRule
  operation?: z.infer<typeof operation>
}
export type ExtensionView = { revision: string; entries: Extension[]; tools?: ToolsView[] }
