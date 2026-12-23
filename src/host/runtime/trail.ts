// Only explicit single-successor material can prove that a requested trail
// ends, diverges or loops. Leave branching, optional and ambiguous references
// to the model. Never open a referenced file automatically.
type Excerpt = { name: string; text: string }
type Requirement = { text: string }
type Gap = { at?: string; detail: string; cycle?: true }

export function trailRequest(requirements: Requirement[]) {
  let ordered = false
  let terminal = false
  for (const { text } of requirements) {
    if (
      /(?:按.*(?:顺序|次序)|依次|逐一|in order).{0,48}(?:文件|路径|资料|file|path)|(?:全部|所有|完整).{0,14}(?:文件名|路径)/i.test(
        text,
      )
    )
      ordered = true
    if (
      /(?:追溯|沿着|逐站|追查|查到|跟到|追到|核对到|顺着).{0,38}(?:终点|末端|最终|最后|尽头)|(?:follow|trace)\b.{0,55}\b(?:end|final|last)\b/i.test(
        text,
      )
    )
      terminal = true
    if (
      /(?:不再|不用|无需|不要|取消|不必).{0,14}(?:文件|顺序|路径|列出)|(?:omit|skip) (?:the )?(?:file|path)/i.test(
        text,
      )
    )
      ordered = false
    if (
      /(?:不再|不用|无需|不要|取消|不必|停止).{0,6}(?:追溯|追查|查到终点)|(?:stop|cancel) tracing\b/i.test(
        text,
      )
    )
      terminal = ordered = false
  }
  return { ordered, terminal }
}

const explicit =
  /(?:下一(?:份|站|条|个|步|项)(?:文件|原件|记录)?|后续文件|转到|接续|去往|^见|来源|next(?: file)?|→)\s*(?:为|是|[:：=])?\s*["'“「`]?([\p{L}\p{N}_./-]+\.(?:md|txt|csv|pdf|log|json|xlsx|docx))(?![a-z0-9])/gimu
const filename = /[\p{L}\p{N}_./-]+\.(?:md|txt|csv|pdf|log|json|xlsx|docx)(?![a-z0-9])/giu
function successor(current: Excerpt, sources: Excerpt[], strict: boolean) {
  const links = new Set<string>()
  for (const line of current.text.split(/[\n。；]/)) {
    if (/可选|选读|附录|另可|另见|optional|作废|废弃|失效|不再/i.test(line)) continue
    const named = [...line.matchAll(explicit)].map((m) => m[1]!)
    if (named.length) {
      if ([...line.matchAll(filename)].length > named.length) return
      for (const name of named) links.add(name)
    } else if (!strict) {
      for (const s of sources) if (s.name !== current.name && line.includes(s.name)) links.add(s.name)
    }
    if (links.size > 1) return
  }
  return links.size === 1 ? [...links][0] : undefined
}

export function traceIssue(
  requirements: Requirement[],
  sources: Excerpt[],
  answers: string[],
  strict = false,
): Gap | undefined {
  const { ordered, terminal } = trailRequest(requirements)
  if (!ordered && !terminal) return
  if (new Set(sources.map((s) => s.name)).size !== sources.length) return
  let start: string | undefined
  for (const [index, { text }] of requirements.entries()) {
    // Naming the newly supplied file does not reset the earlier origin.
    const from = sources.filter((s) => text.includes(s.name))
    if (from.length !== 1) continue
    const name = from[0]!.name
    if (
      index === 0 ||
      /(?:从|起点(?:为|改为|是)?|\bfrom)\s*["'「“`]?\s*$/iu.test(text.slice(0, text.indexOf(name)))
    )
      start = name
  }
  if (strict && !start) return
  let current = sources.find((s) => s.name === start) ?? sources[0]
  if (!current) return { detail: '缺少起点原件。' }
  const chain: string[] = []
  while (current) {
    chain.push(current.name)
    const name = successor(current, sources, strict)
    if (!name) break
    const at = current.name
    if (chain.includes(name))
      return { cycle: true, at, detail: '从 ' + at + ' 回到了 ' + name + '，未查到末端。' }
    current = sources.find((s) => s.name === name)
    if (!current) return { at, detail: '从 ' + at + ' 指向的 ' + name + ' 尚未核实，缺少后续依据。' }
  }
  if (strict) return
  const end = sources.find((s) => s.name === chain.at(-1))!
  const label =
    /(证号|箱号|批次号|批号|凭证号?|交接代码|确认码|序列号|登记号)\s*(?:为|是|[:：])?\s*([A-Z0-9][A-Z0-9-]{2,30})(?![A-Za-z0-9-])/g
  const exact = new Map<string, Set<string>>()
  for (const line of end.text.split(/[。\n；]/)) {
    if (/作废|旧|失效|取消|撤销|注销|过期|无效|不是|非有效/.test(line)) continue
    for (const match of line.matchAll(label)) {
      const [, field, code] = match
      if (!field || !code || !/\d/.test(code)) continue
      const values = exact.get(field) ?? new Set<string>()
      values.add(code)
      exact.set(field, values)
    }
  }
  for (const [field, values] of exact) {
    const [code] = values
    if (!code || values.size !== 1 || !requirements.some((r) => r.text.includes(field))) continue
    if (
      requirements.some(
        (r) => r.text.includes(field) && /(?:不用|无需|只要|不再|改为|不要|不必|取消)/.test(r.text),
      )
    )
      continue
    if (!answers.some((a) => a.match(/[A-Za-z0-9-]+/g)?.includes(code)))
      return { at: end.name, detail: end.name + ' 中的' + field + '为 ' + code + '，初稿未能对应。' }
  }
  if (!ordered || chain.length < 2) return
  for (const answer of answers) {
    let at = 0
    for (const name of chain) {
      const pos = answer.indexOf(name, at)
      if (pos < 0) break
      at = pos + name.length
      if (name === chain.at(-1)) return
    }
  }
  const absent = chain.find((n) => !answers.some((text) => text.includes(n)))
  return {
    at: absent ?? end.name,
    detail: absent
      ? '初稿未列出原件 ' + absent + '，请核对文件名。'
      : '初稿文件顺序与已读原件的引用关系不一致。',
  }
}
