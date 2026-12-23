// Web import, CLI, the installed catalog and backup all use this selection.
// Never discover files outside the user-selected folder or resolve a path
// supplied by a model. Document links are resolved against their own guide.
export const documentFolders = ['references', 'assets', 'examples', 'templates']
export const perDocument = 256_000
export const documentLimit = 96
export const packageLimit = 1_800_000
export type SkillDocument = { path: string; text: string }
export type SkillDependencies = {
  missing: string[]
  problems: string[]
  programs: string[]
  runnable: string[]
  helpers: number
}
const portable = (name: string) =>
  /^[\p{L}\p{N}_][\p{L}\p{N}\p{M} ._()-]{0,119}$/u.test(name) &&
  !/[\s.]$/.test(name) &&
  !/^(?:(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)|node_modules$|__pycache__$)/i.test(name)
export const programPath = (path: string) =>
  /\.(py|[cm]?js|[cm]?ts|sh|bash|ps1|rb|go)$/i.test(path) || !path.split('/').at(-1)!.includes('.')
export const binaryPath = (path: string) => /^assets\/.+\.(?:png|jpe?g|webp|woff2)$/i.test(path)
export const scriptData = (path: string) => /\.(?:xsd|xml)$/i.test(path)
export const referencePath = (path: string) =>
  !programPath(path) && !binaryPath(path) && !scriptData(path)
export function programRuntime(path: string) {
  if (path.endsWith('.py')) return 'python' as const
  if (/\.[cm]?[jt]s$/.test(path)) return 'node' as const
}
export function documentPath(path: string) {
  const parts = path.split('/')
  return (
    path.length <= 200 &&
    parts.length <= 8 &&
    parts.every(portable) &&
    !/^skill\.md$/i.test(path) &&
    (/\.(md|txt|csv|tsv|json|jsonl|yaml|yml|html?)$/i.test(path) ||
      programPath(path) ||
      scriptData(path) ||
      binaryPath(path))
  )
}
export function defaultDocument(path: string) {
  return (
    documentFolders.includes(path.split('/')[0]!) &&
    /\.(md|txt|csv|tsv|json|jsonl|yaml|yml)$/i.test(path)
  )
}
export function encodeDocument(path: string, bytes: Uint8Array) {
  if (!binaryPath(path)) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  let raw = ''
  for (let start = 0; start < bytes.length; start += 8192)
    raw += String.fromCharCode(...bytes.subarray(start, start + 8192))
  return btoa(raw)
}
export function documentsProblem(documents: SkillDocument[]) {
  if (documents.length > documentLimit) return '最多导入 96 份配套文件'
  const seen = new Set<string>()
  let size = 0
  for (const { path, text } of documents) {
    if (!documentPath(path)) return '配套文件须使用技能目录内的相对路径和受支持的格式'
    const key = path.normalize('NFC').toLowerCase()
    if (seen.has(key)) return '参考资料包含重名文件，请先改名'
    seen.add(key)
    if (text.includes('\0')) return '参考资料须为 UTF-8 文本'
    let bytes: number
    if (binaryPath(path)) {
      try {
        const raw = atob(text)
        if (btoa(raw) !== text) return '请核对静态资源编码'
        bytes = raw.length
      } catch {
        return '请核对静态资源编码'
      }
    } else bytes = new TextEncoder().encode(text).length
    if (bytes > perDocument) return '每份配套文件最多 256 KB'
    size += bytes
  }
  if (size > packageLimit) return '技能配套文件合计最多 1.8 MB'
}

type Candidate = { path: string; text?: string }
const external = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i
function relativePath(source: string, href: string) {
  const parts = source.split('/').slice(0, -1)
  for (const part of href.split('/')) {
    if (part === '.') continue
    if (part === '..') {
      if (!parts.length) return
      parts.pop()
    } else if (!portable(part)) return
    else parts.push(part)
  }
  return parts.join('/')
}

// Collect explicit local links and ordinary script invocations. Do not turn
// output examples, URL suffixes or every filename in prose into requirements.
export function skillSelection(
  markdown: string,
  candidates: Candidate[],
): SkillDependencies & { paths: string[] } {
  const files = new Map(candidates.filter((f) => documentPath(f.path)).map((f) => [f.path, f]))
  const chosen = new Set<string>(),
    programs = new Set<string>(),
    missing = new Set<string>(),
    problems = new Set<string>()
  const queue: Candidate[] = [{ path: 'SKILL.md', text: markdown }]
  function select(path: string, entry = false) {
    const row = files.get(path)
    if (!row) return
    if (entry && programPath(path)) programs.add(path)
    if (chosen.has(path)) return
    chosen.add(path)
    if (referencePath(path) && /\.md$/i.test(path)) queue.push(row)
  }
  for (const path of files.keys()) if (defaultDocument(path)) select(path)
  const flat = new Map<string, string[]>()
  for (const path of files.keys()) {
    const key = path.split('/').at(-1)!
    flat.set(key, [...(flat.get(key) ?? []), path])
  }
  for (let i = 0; i < queue.length; i++) {
    const source = queue[i]!
    if (!source.text) continue
    function use(raw: string, explicit: boolean) {
      if (!raw || raw.length > 600 || external.test(raw)) return
      let href = raw.split(/[?#]/, 1)[0]!
      if (!href || href.endsWith('/')) return
      try {
        href = decodeURIComponent(href)
      } catch {
        if (explicit) problems.add(raw)
        return
      }
      if (/^(\.\/)?skill\.md$/i.test(href) || /^(?:\.\w+|url|link|https?)$/i.test(href)) return
      const relative = relativePath(source.path, href)
      const local = href.replace(/^\.\//, '')
      const direct = files.has(local) && !href.startsWith('../') ? local : undefined
      if (!relative && !direct) {
        if (explicit) problems.add(raw)
        return
      }
      const basename = flat.get(href)
      const found =
        relative && files.has(relative)
          ? relative
          : (direct ??
            (basename?.length === 1 && (!explicit || programPath(local)) ? basename[0] : undefined))
      if (found) select(found, true)
      else if (explicit || /^(?:scripts|references|assets|templates|examples)\//.test(local)) {
        const expected = /^(?:scripts|references|assets|templates|examples)\//.test(local)
          ? local
          : relative
        if (expected && documentPath(expected)) missing.add(expected)
        else problems.add(raw)
      }
    }
    const prose = source.text
      .replace(
        /\]\(\s*(?:<([^>\n]{1,600})>|([^\s)\n]{1,600}))(?:\s+["'][^"'\n]*["'])?\s*\)/g,
        (_, angle: string, plain: string) => {
          use(angle || plain, true)
          return ']'
        },
      )
      .replace(/(?:https?:|file:|\/\/)[^\s>)`]+/gi, ' ')
    // Some skill authors show commands from the repository root. Strip only
    // a known package prefix, and only when the referenced local file exists.
    for (const match of prose.matchAll(
      /(?:^|[=\s`"'])(?:\.\/)?(?:\.agents|\.opencode|\.claude|\.codex)\/skills\/[A-Za-z0-9_-]+\/([\w./-]+\.[\w]+)/gm,
    )) {
      if (files.has(match[1]!)) select(match[1]!, true)
    }
    // Backtick-delimited names may include spaces or a local program with no extension.
    for (const match of prose.matchAll(/`([^`\n]{1,256})`/g)) {
      const value = match[1]!.trim()
      if (
        files.has(value) ||
        /^(?:\.\/)?(?:(?:scripts|references|templates|assets|examples)\/[\w./-]+|[\w-]+\.(?:py|mjs|js|sh))$/i.test(
          value,
        )
      )
        use(value, true)
      const first = value.split(/\s/, 1)[0]!
      if (files.has(first) && !first.includes('.')) use(first, false)
    }
    for (const match of prose.matchAll(
      /(?:^|[\s`'"(<，。、（：])((?:\.\/)?(?:[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\/){0,7}[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.(?:md|txt|csv|tsv|jsonl?|ya?ml|html?|py|[cm]?[jt]s|sh|bash|ps1|rb|go|xml|xsd|png|jpe?g|webp|woff2))(?=$|[^\w/-])/gimu,
    ))
      use(match[1]!, false)
  }
  // The invoked entry may import its sibling modules or load local schemas.
  // These files are staged as data only, never exposed as extra entry points.
  if ([...programs].some((p) => p.startsWith('scripts/'))) {
    for (const path of files.keys())
      if (path.startsWith('scripts/') && (scriptData(path) || /\.(py|[cm]?[jt]s)$/i.test(path)))
        select(path)
  }
  const paths = [...chosen].sort()
  const entries = [...programs].sort()
  return {
    paths,
    programs: entries,
    runnable: entries.filter((p) => !!programRuntime(p)),
    missing: [...missing].sort().slice(0, 48),
    problems: [...problems].sort().slice(0, 48),
    helpers: paths.filter((p) => !programs.has(p) && !referencePath(p)).length,
  }
}

// Read only files reached by the manifest. Each pass loads the next layer
// of Markdown references. The shared limit also bounds cycles and depth.
export function* collectSkill(markdown: string, inventory: { path: string; size: number }[]) {
  const index = new Map(inventory.map((row) => [row.path, row]))
  const contents = new Map<string, string>()
  let total = 0
  for (;;) {
    const { paths, ...dependencies } = skillSelection(
      markdown,
      inventory.map(({ path }) => ({ path, text: contents.get(path) })),
    )
    if (paths.length > documentLimit) throw Error('配套文件超过 96 份，请精简技能目录。')
    const batch = paths.filter((path) => !contents.has(path))
    if (!batch.length) {
      const documents = paths.map((path) => ({ path, text: contents.get(path)! }))
      const issue = documentsProblem(documents)
      if (issue) throw Error(issue)
      return { documents, dependencies }
    }
    for (const path of batch) {
      const bytes = index.get(path)!.size
      total += bytes
      if (bytes > perDocument || total > packageLimit)
        throw Error('配套文件单份最多 256 KB、共 1.8 MB。请精简技能目录。')
      const text: string = yield path
      contents.set(path, text)
    }
  }
}
