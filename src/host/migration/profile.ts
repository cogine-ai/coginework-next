import { z } from 'zod'
import type { Agent, Method, Schedule } from '../../protocol/views.ts'
import { readSkill } from '../extensions/skills.ts'
import { nextTime } from '../schedules.ts'
import { check } from '../errors.ts'
import { Snapshot, problem, type Notice } from './source.ts'
import { messages } from './display.ts'

const title = z.string().trim().min(1).max(128)
const profileSchema = z.object({
  id: title.optional(),
  name: title.optional(),
  description: z.string().optional(),
})
const ownership = z.object({
  schema_version: z.literal(1),
  owner_agent_id: title,
  owner_scope_id: title,
  skill_id: title,
  revision: z.int().positive(),
})
const settings = z.object({
  enabled: z.boolean().default(false),
  channels: z.array(z.string()).nullish(),
  self_improvement: ownership.optional(),
})
const manifest = z.object({ skills: z.record(z.string(), z.unknown()) })
type Identify = (kind: 'agent' | 'method' | 'task' | 'schedule', id: string) => string
export type Scope = {
  folder: Snapshot
  agent: string
  identify: Identify
  warn: (notice: Notice) => void
}
export function profile(folder: Snapshot) {
  return profileSchema.parse(folder.json('agent.json') ?? {})
}
export function readProfile(scope: Scope, withMemory: boolean): { owner: Agent; guide?: string } {
  const { folder, agent, identify, warn } = scope
  const data = profile(folder)
  check(!data.id || data.id === agent, 'agent_mismatch', '旧助手编号和目录不一致')
  const read = (file: string) => {
    try {
      return folder.read(file) ?? ''
    } catch (e) {
      warn({ record: file, reason: problem(e) })
      return ''
    }
  }
  // Old work rules often include obsolete tools and heartbeat routines.
  // Keep the source available to the user, out of the assistant's prompt.
  const rules = withMemory ? read('AGENTS.md') : ''
  if (rules.length > 65536)
    warn({ record: 'AGENTS.md', reason: '工作规则超过 65,536 个字符，请从旧版副本中选择需要的段落' })
  const guide = rules.length <= 65536 && rules.trim() ? rules : undefined
  const instructions = [data.description, withMemory ? read('SOUL.md') : undefined]
    .filter(Boolean)
    .join('\n')
  const memory = withMemory ? [read('PROFILE.md'), read('MEMORY.md')].filter(Boolean).join('\n\n') : ''
  if (instructions.length > 16000 || memory.length > 8000)
    warn({ record: agent, reason: '工作说明或偏好超过上限，超长内容不自动迁移' })
  return {
    guide,
    owner: {
      id: identify('agent', agent),
      name: data.name ?? agent,
      color: 'blue',
      instructions: instructions.length > 16000 ? '' : instructions,
      memory: memory.length > 8000 ? '' : memory,
      revision: 1,
      archived: false,
    },
  }
}

export function readMethods(scope: Scope) {
  const { folder, agent, identify, warn } = scope
  const methods: { original: string; value: Method }[] = []
  let entries: Record<string, unknown> = {}
  const dirs = ['skills', 'skill'].map((dir) => folder.dir(dir)).filter((x) => !!x)
  const names = new Set(dirs.flatMap((dir) => dir.children()))
  const raw = folder.json('skill.json')
  if (raw !== undefined) entries = manifest.parse(raw).skills
  const ids = new Set<string>()
  for (const name of new Set([...Object.keys(entries), ...names])) {
    try {
      const entry = settings.parse(Object.hasOwn(entries, name) ? entries[name] : {})
      const exclusive = entry.self_improvement
      check(
        !exclusive || exclusive.owner_agent_id === agent,
        'owner_mismatch',
        '专属技能的所属助手不匹配，已隔离',
      )
      const paths = dirs.flatMap((dir) => dir.path(name, 'SKILL.md') ?? [])
      check(
        paths.length === 1,
        'missing_skill',
        paths.length ? '存在两个同名技能，请核实来源' : '技能正文缺失或来自外部挂载',
      )
      const skill = readSkill(paths[0]!, name)
      check(skill.body.length <= 64000, 'long', '技能正文过长，未导入')
      const original = exclusive?.skill_id ?? name
      const id = identify('method', original)
      check(!ids.has(id), 'duplicate', '技能标识重复，跳过额外记录')
      ids.add(id)
      if (!Object.hasOwn(entries, name)) warn({ record: name, reason: '没有启停状态，按停用导入' })
      const rev = exclusive?.revision ?? 1
      methods.push({
        original,
        value: {
          id,
          agentId: identify('agent', agent),
          name: skill.name,
          description: skill.description.slice(0, 600),
          instructions: skill.body,
          enabled: entry.enabled,
          revision: rev,
          updated: 0,
          legacy: {
            skillId: original,
            ownerId: agent,
            scopeId: exclusive?.owner_scope_id,
            revision: rev,
            digest: skill.version,
            channels: entry.channels ?? [],
          },
        },
      })
    } catch (e) {
      warn({ record: name, reason: problem(e) })
    }
  }
  return methods
}
const task = z.object({
  id: title,
  name: title,
  schedule: z.object({
    type: z.literal('cron').default('cron'),
    cron: title,
    timezone: title.default('UTC'),
  }),
  task_type: z.enum(['text', 'agent']).default('agent'),
  text: z.string().nullish(),
  request: z.object({ input: z.unknown().optional() }).nullish(),
})
export function readSchedules(scope: Scope) {
  const { folder, agent, identify, warn } = scope
  const schedules: { original: string; value: Schedule }[] = []
  const raw = folder.json('jobs.json')
  if (raw === undefined) return schedules
  const jobs = z.object({ version: z.literal(1).optional(), jobs: z.array(z.unknown()) }).parse(raw)
  const ids = new Set<string>()
  for (const [index, row] of jobs.jobs.entries()) {
    try {
      const r = task.parse(row)
      const { cron, timezone } = r.schedule
      nextTime(cron, timezone, Date.now())
      const input = r.request?.input
      const body =
        r.text ??
        (typeof input === 'string'
          ? input
          : Array.isArray(input)
            ? messages(input, 'user', () => {
                throw Error('missing material')
              })
            : '')
      check(body.trim() && body.length < 64000, 'incomplete', '计划缺少可用正文')
      check(!ids.has(r.id), 'duplicate', '计划标识重复')
      ids.add(r.id)
      schedules.push({
        original: r.id,
        value: {
          id: identify('schedule', r.id),
          agentId: identify('agent', agent),
          enabled: false,
          name: r.name,
          cron,
          timezone,
          revision: 1,
          next: null,
          text: r.task_type === 'text' ? '/提醒 ' + body : body,
        },
      })
    } catch (e) {
      warn({ record: 'jobs.json #' + (index + 1), reason: '仅迁移五段周期计划。' + problem(e) })
    }
  }
  return schedules
}
