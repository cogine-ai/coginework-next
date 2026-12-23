import { describe } from '../i18n/tables.ts'
import { commandName, methodTemplate } from '../i18n/labels.ts'
import { tr } from '../i18n/workspace.ts'
import type { Directory } from '../../src/protocol/client.ts'
import type { Home, Item, Resource } from '../../src/protocol/views.ts'
import { shortcuts, englishCommands, type Shortcut } from '../../src/protocol/shortcuts.ts'
import type { Draft } from './drafts.ts'

export type Trigger = {
  kind: 'command' | 'mention'
  query: string
  start: number
  end: number
  text: string
}
export type Option = {
  id: string
  kind: 'command' | 'method' | 'skill' | 'folder' | 'resource' | 'file'
  name: string
  detail: string
  patch?: Partial<Draft>
  file?: Resource
  entry?: Directory['files'][number]
}

export function completion(text: string, at: number): Trigger | undefined {
  if (!at || (at < text.length && !/\s/.test(text[at]!))) return
  const prefix = text.slice(0, at)
  if (prefix.split('```').length % 2 === 0 || prefix.split('\n').at(-1)!.split('`').length % 2 === 0)
    return
  const match =
    /^\/([^\s/]{0,64})$/.exec(prefix) ?? /(?:^|[\s，。、：；（])@([^\s@]{0,120})$/.exec(prefix)
  if (!match) return
  const query = match[1]!
  const start = at - query.length - 1
  return { text, start, end: at, query, kind: text[start] === '/' ? 'command' : 'mention' }
}

function matches(query: string, s: string) {
  return s.toLowerCase().normalize('NFC').includes(query.toLowerCase().normalize('NFC'))
}
export function commands(query: string, home: Home, agentId: string) {
  const rows: Option[] = shortcuts.map((name) => ({
    id: name,
    kind: 'command',
    name: '/' + commandName(name),
    detail: methodTemplate(name).hint,
    patch: { methodId: undefined, skill: undefined },
  }))
  for (const m of home.methods) {
    if (m.enabled && m.agentId === agentId)
      rows.push({
        id: m.id,
        kind: 'method',
        name: m.name,
        detail: m.recipe ? tr('本机复算 · {0}', describe(m.recipe)) : m.description || tr('助手方法'),
        patch: { methodId: m.id, skill: undefined },
      })
  }
  for (const s of home.extensions) {
    if (s.source === 'skill' && s.available && s.version)
      rows.push({
        id: s.id,
        kind: 'skill',
        name: s.name,
        detail: tr('技能 · {0}', s.id),
        patch: { methodId: undefined, skill: { id: s.id, version: s.version } },
      })
  }
  return rows
    .filter((x) =>
      matches(
        query,
        [x.name, x.id, x.detail, x.kind === 'command' ? englishCommands[x.id as Shortcut] : ''].join(
          ' ',
        ),
      ),
    )
    .slice(0, 30)
}

export function mentions(
  query: string,
  home: Home,
  item: Item | undefined,
  draft: Draft,
  directory?: Directory,
) {
  const results: Option[] = []
  const known = new Set(draft.files.map((f) => f.id))
  const picked = new Set(draft.files.filter((f) => f.rootId).map((f) => f.rootId + '/' + f.path))
  const label = (f: Resource) =>
    f.path ? (home.roots.find((r) => r.id === f.rootId)?.name ?? tr('目录')) + ' / ' + f.path : ''
  function resource(file: Resource, detail: string) {
    if (known.has(file.id) || !matches(query, file.name + ' ' + detail)) return
    known.add(file.id)
    results.push({
      id: file.id,
      kind: 'resource',
      name: file.name,
      detail: detail + ' · ' + file.hash.slice(0, 8),
      file,
    })
  }
  for (const file of item?.artifacts ?? []) {
    const current = file.editions.find((e) => e.version === file.version)
    if (current) resource(current.resource, tr('工作成果 · 第 {0} 版', current.version))
  }
  for (const f of item?.resources ?? []) resource(f, tr('任务原件{0}', f.path ? ' · ' + label(f) : ''))
  const roots = item?.task.roots ?? draft.roots
  const files: Option[] = []
  for (const entry of directory?.files ?? []) {
    const id = entry.rootId + '/' + entry.path
    if (picked.has(id)) continue
    const number = roots.indexOf(entry.rootId) + 1
    const base = home.roots.find((r) => r.id === entry.rootId)
    files.push({
      id,
      kind: 'file',
      name: entry.name,
      entry,
      detail: tr('目录 {0} · {1} / {2}', number, base?.name ?? '', entry.path),
    })
  }
  const shown = [...results.slice(0, 12), ...files.slice(0, 15)]
  if (home.access === 'owner' && (!shown.length || directory?.more || files.length > 15))
    shown.push({
      id: 'browse',
      kind: 'folder',
      name: tr('浏览工作目录'),
      detail: tr('选择位置或查找更多文件'),
    })
  return shown
}
