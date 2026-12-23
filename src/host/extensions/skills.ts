import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { z } from 'zod'
import { check } from '../errors.ts'
import { inspectSkill } from './skill-documents.ts'
import { referencePath } from '../../protocol/skill-files.ts'
import { digest } from '../store.ts'

export type Skill = { id: string; name: string; description: string; body: string; version: string }
export function readSkill(file: string, id: string): Skill {
  const info = lstatSync(file)
  check(info.isFile() && info.size <= 128000, 'bad_skill', '请选择小于 128 KB 的 SKILL.md', 422)
  return parseSkill(readFileSync(file, 'utf8'), id)
}
export function parseSkill(markdown: string, id: string): Skill {
  check(Buffer.byteLength(markdown) <= 128000, 'bad_skill', '请选择小于 128 KB 的 SKILL.md', 422)
  const text = markdown.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)
  const meta = z
    .object({
      name: z.string().min(1).max(128).default(id),
      description: z.string().max(8192).default(''),
    })
    .parse(header ? parse(header[1]!, { maxAliasCount: 10 }) : {})
  const body = text.slice(header?.[0].length ?? 0).trim()
  check(body, 'empty_skill', '方法正文为空')
  return {
    id,
    name: meta.name,
    description: meta.description,
    body,
    version: digest(text).slice(0, 16),
  }
}
export function loadSkills(folder: string) {
  const skills: (Skill & ReturnType<typeof inspectSkill> & { markdownVersion: string })[] = []
  const failed: string[] = []
  if (existsSync(folder) && lstatSync(folder).isDirectory())
    for (const dir of readdirSync(folder, { withFileTypes: true })) {
      if (!dir.isDirectory() || !dir.name.match(/^[a-zA-Z0-9_-]{1,64}$/)) continue
      try {
        const path = join(folder, dir.name)
        const skill = readSkill(join(path, 'SKILL.md'), dir.name)
        const { documents, dependencies } = inspectSkill(path, skill.body)
        const version = documents.length
          ? digest(JSON.stringify([skill.version, documents])).slice(0, 16)
          : skill.version
        skills.push({ ...skill, documents, dependencies, version, markdownVersion: skill.version })
      } catch {
        failed.push(dir.name)
      }
    }
  return { skills, failed }
}

// Above one short page, include directly named matches first. Browsing the
// rest does not add their bodies (or reference text) to unrelated requests.
export function skillRef(s: Pick<Skill, 'id' | 'version'>) {
  return digest(s.id + '@' + s.version).slice(0, 12)
}
export const skillPageSize = 12
export function skillSummaries(list: Skill[], text: string) {
  const query = text.toLowerCase()
  const named = (s: Skill) => query.includes(s.name.toLowerCase()) || query.includes(s.id.toLowerCase())
  const candidates =
    list.length > skillPageSize ? [...list.filter(named), ...list.filter((s) => !named(s))] : list
  const visible =
    list.length > skillPageSize
      ? Math.min(skillPageSize, Math.max(4, list.filter(named).length))
      : skillPageSize
  const lines = candidates
    .slice(0, visible)
    .map(
      (s) =>
        '技能 ' + s.id + ' ref=' + skillRef(s) + '：' + s.name + ' · ' + s.description.slice(0, 120),
    )
  if (list.length > skillPageSize)
    lines.push(
      '已启用 ' +
        list.length +
        ' 项技能。上面仅列部分。请先用 find_skills 传具体关键词查全部技能和参考资料，避免逐个试读。',
    )
  return lines
}
type Searchable = Skill & { documents?: { path: string; bytes: number }[] }

// Search the verified reference texts only when the agent asks, without
// sending a shelf of instructions or any executable content to the model.
export function findSkills(
  list: Searchable[],
  query: string,
  start: number,
  read?: (skill: Skill, path: string) => string,
) {
  const terms = query.toLowerCase().trim().split(/\s+/)
  const alternatives = [
    ...new Set(
      terms.flatMap((term) => [
        ...(term.match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? []),
        ...Array.from(term.matchAll(/(?=(\p{Script=Han}{2}))/gu), (match) => match[1]!),
      ]),
    ),
  ].slice(0, 24)
  function rank(text: string) {
    if (terms.every((t) => text.includes(t))) return Infinity
    return alternatives.reduce((n, part) => n + Number(text.includes(part)), 0)
  }
  let budget = 2 * 1024 * 1024,
    files = 96,
    incomplete = false
  const scored = list.map((s) => {
    const text = [s.id, s.name, s.description].join('\n').toLowerCase()
    if (terms.every((t) => text.includes(t)))
      return { s, score: Infinity, priority: 0, path: undefined }
    const guide = text + '\n' + s.body.toLowerCase()
    let score = rank(guide)
    let path: string | undefined
    for (const doc of s.documents ?? []) {
      if (score === Infinity) break
      if (!referencePath(doc.path)) continue
      const label = guide + '\n' + doc.path.toLowerCase()
      let relevance = rank(label)
      if (relevance !== Infinity && read) {
        if (doc.bytes > budget || files <= 0) incomplete = true
        else {
          files--
          budget -= doc.bytes
          try {
            relevance = rank(label + '\n' + read(s, doc.path).toLowerCase())
          } catch {
            incomplete = true
          }
        }
      }
      if (relevance > score) {
        path = doc.path
        score = relevance
      }
    }
    return { s, score, priority: path ? 2 : 1, path }
  })
  const exact = scored.some((m) => m.score === Infinity)
  const hits = scored
    .filter((m) => (exact ? m.score === Infinity : m.score > 0))
    .sort((a, b) => (a.score === b.score ? a.priority - b.priority : b.score - a.score))
  const results = hits
    .slice(start, start + skillPageSize)
    .map(({ s: { id, version, name, description }, path }) => ({
      ref: skillRef({ id, version }),
      path,
      id,
      version,
      name,
      description: description.slice(0, 800),
    }))
  return {
    total: hits.length,
    results,
    hint: results.some((r) => r.path)
      ? '有 path 时直接用 read_skill 一次传 ref 和 path 读取原文。已读同一版资料且足以回答时无需再查目录。'
      : undefined,
    approximate: (!exact && hits.length > 0) || undefined,
    incomplete: incomplete ? '部分参考资料尚未检索，可按技能名称或路径查找。' : undefined,
    nextOffset: start + results.length < hits.length ? start + results.length : undefined,
  }
}
