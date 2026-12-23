import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  extensionAction,
  extensionConfig,
  type ExtensionView,
  type Connector,
  type SkillRef,
} from '../../protocol/extensions.ts'
import type { Extension } from '../../protocol/views.ts'
import { saveConfig } from '../config-file.ts'
import { digest, stable } from '../store.ts'
import { WorkError, check } from '../errors.ts'
import type { Work } from '../work.ts'
import { ConnectorPool } from './mcp.ts'
import { saveSkill, pinnedDocument } from './skill-documents.ts'
import { referencePath, type SkillDocument } from '../../protocol/skill-files.ts'
import { loadSkills, parseSkill } from './skills.ts'

function read(file: string) {
  if (!existsSync(file)) return extensionConfig.parse({ version: 1 })
  try {
    const st = lstatSync(file)
    if (!st.isFile() || st.size > 2_500_000) return
    return extensionConfig.parse(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return
  }
}
export function extensionCatalog(work: Work, native: Extension[]) {
  const folder = join(work.db.root, 'skills')
  const file = join(work.db.root, 'extensions.json')
  const pool = new ConnectorPool([])
  function load(install?: { id: string; credential: string }) {
    const config = read(file)
    const { skills, failed } = loadSkills(folder)
    const enabled = config?.mcp.filter((s) => s.enabled) ?? []
    const active = skills.filter((s) => config && !config.disabledSkills.includes(s.id))
    pool.configure(enabled)
    if (install) pool.authorize(install.id, install.credential)
    const servers = enabled.filter((c) => c.transport !== 'http' || !c.temporary || pool.epoch(c.id))
    work.skills.clear()
    for (const s of active)
      work.skills.set(s.id, { version: s.version, name: s.name, programs: s.dependencies.runnable })
    const entries: Extension[] = [...native]
    if (!config)
      entries.push({
        id: 'configuration',
        source: 'builtin',
        name: 'extensions.json',
        available: false,
        detail: '配置格式无效。修复后点击重新加载。',
      })
    for (const s of skills)
      entries.push({
        id: s.id,
        source: 'skill',
        name: s.name,
        detail: s.description,
        documentCount: s.documents.filter((f) => referencePath(f.path)).length || undefined,
        dependencies: s.dependencies,
        version: s.version,
        available: active.includes(s),
      })
    for (const id of failed)
      entries.push({ id, name: id, source: 'skill', detail: '无法解析 SKILL.md', available: false })
    for (const c of config?.mcp ?? [])
      entries.push({
        id: c.id,
        source: 'mcp',
        name: c.id,
        detail: c.description,
        transport: c.transport,
        tools: c.allow,
        approvalTools: c.allow.filter((t) => !c.readOnly.includes(t)),
        temporary:
          c.transport === 'http' && c.temporary
            ? { address: new URL(c.url).origin, active: !!pool.epoch(c.id) }
            : undefined,
        version: digest(stable(pool.epoch(c.id) ? [c, pool.epoch(c.id)] : c)).slice(0, 16),
        available: c.enabled,
      })
    work.extensions = entries
    const revision = digest(stable([config ?? null, entries])).slice(0, 16)
    return { config, active, servers, view: { revision, entries } }
  }
  let state = load()
  function skill({ id, version }: SkillRef) {
    const entry = state.active.find((s) => s.id === id && s.version === version)
    check(entry, 'unknown_skill', '技能已更改或停用，请重新选择')
    return entry
  }
  function install(id: string, markdown: string, documents: SkillDocument[] = []) {
    try {
      parseSkill(markdown, id)
    } catch {
      throw new WorkError('bad_skill', '请检查技能的 YAML 标头、正文和大小', 422)
    }
    saveSkill(folder, id, markdown, documents)
  }
  function save(mcp: Connector[], disabledSkills: string[]) {
    const next = extensionConfig.parse({ version: 1, mcp, disabledSkills })
    check(
      Buffer.byteLength(JSON.stringify(next, null, 2)) <= 2_500_000,
      'large_config',
      '连接器配置文件过大',
    )
    saveConfig(file, next)
  }
  function refresh(install?: { id: string; credential: string }) {
    state = load(install)
    work.db.publish({ type: 'reset', cursor: work.db.cursor })
    return state.view
  }
  async function change(raw: unknown): Promise<ExtensionView> {
    const action = extensionAction.parse(raw)
    if (action.kind === 'reload') return refresh()
    if (action.kind === 'probe' || action.kind === 'list') {
      const snapshot = state.view
      const tools =
        action.kind === 'probe'
          ? await pool.probe(action.config, action.credential)
          : await pool.list(action.id)
      check(snapshot === state.view, 'conflict', '扩展已变更，请重新检查')
      return {
        ...snapshot,
        tools: tools.map(({ name, description, version, readOnly, ...info }) => ({
          ...('inputs' in info ? { inputs: info.inputs, outputs: info.outputs } : {}),
          name,
          description,
          version,
          readOnly,
          receipt:
            action.kind === 'list'
              ? pool.config(action.id).receipts?.find((r) => r.tool === name)
              : undefined,
          operation:
            action.kind === 'list'
              ? pool.config(action.id).operations?.find((o) => o.tool === name)
              : undefined,
          checks:
            action.kind === 'list'
              ? pool
                  .config(action.id)
                  .checks?.filter((r) => r.tool === name)
                  .map((r) => ('after' in r ? '提交后 ' : '提交前 ') + r.label)
              : undefined,
        })),
      }
    }
    const { config } = state
    check(config, 'config_invalid', '请先修复 extensions.json 并重新加载')
    const disk = read(file)
    check(
      action.revision === state.view.revision && disk && stable(disk) === stable(config),
      'conflict',
      '扩展配置已变更，请重新加载后再操作',
    )
    const { mcp, disabledSkills } = config
    if (action.kind === 'credential') {
      pool.authorize(action.id, action.credential)
      return refresh()
    }
    if (action.kind === 'skill') {
      install(action.id, action.markdown, action.documents)
    } else if (action.kind === 'connector') {
      check(!mcp.some((c) => c.id === action.config.id), 'exists', '该标识已使用，请换一个')
      if (action.credential)
        check(
          action.config.transport === 'http' && action.config.temporary && action.config.enabled,
          'wrong_auth',
          '此服务未启用临时令牌',
        )
      save([...mcp, action.config], disabledSkills)
      if (action.credential) return refresh({ id: action.config.id, credential: action.credential })
    } else if (action.kind === 'toggle' && action.source === 'skill') {
      const s = state.view.entries.find((s) => s.source === 'skill' && s.id === action.id)
      check(s?.version, 'missing_skill', '没有找到可用技能')
      const set = new Set(disabledSkills)
      if (action.enabled) set.delete(action.id)
      else set.add(action.id)
      save(mcp, [...set])
    } else {
      check(
        mcp.some((c) => c.id === action.id),
        'connector_off',
        '没有找到连接器',
      )
      save(
        action.kind === 'remove'
          ? mcp.filter((c) => c.id !== action.id)
          : mcp.map((c) => (c.id === action.id ? { ...c, enabled: action.enabled } : c)),
        disabledSkills,
      )
    }
    return refresh()
  }
  return {
    pool,
    skill,
    programFiles(ref: SkillRef) {
      const entry = skill(ref)
      const base = join(folder, entry.id)
      check(
        lstatSync(folder).isDirectory() && lstatSync(base).isDirectory(),
        'stale_skill',
        '技能目录已变化。',
      )
      const file = join(base, 'SKILL.md')
      const info = lstatSync(file)
      check(info.isFile() && info.size <= 128000, 'stale_skill', '技能说明已更改。')
      const text = readFileSync(file, 'utf8')
      check(
        parseSkill(text, entry.id).version === entry.markdownVersion,
        'stale_skill',
        '技能说明已更改，请重新载入。',
      )
      return [
        { path: 'SKILL.md', text },
        ...entry.documents.map(({ path }) => ({
          path,
          text: pinnedDocument(folder, entry.id, entry.documents, path),
        })),
      ]
    },
    document: (ref: SkillRef, path: string) =>
      pinnedDocument(folder, ref.id, skill(ref).documents, path),
    change,
    get current() {
      return state
    },
  }
}
