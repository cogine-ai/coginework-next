type FileRole = 'input' | 'output' | 'original' | 'exclude' | undefined
// Normalize the instruction only. File spelling and offsets belong to the
// original message, including filenames that happen to contain a verb.
export function editInstruction(text: string) {
  return text.replace(
    /(?:不(?:需要|用|要|必)?|无需)\s{0,8}(?:再|作|做|进行)?(?:任何|额外|其他|进一步的?)?\s{0,8}(?=修改|改动|更改|编辑|更新|替换|写回|覆盖)/gu,
    '不要',
  )
}
// Literal references only. Quotes preserve spaces. The verb is a hint for
// distinguishing sources from outputs, never authority to access a directory.
export function fileReferences(text: string, exists?: (path: string) => boolean) {
  const refs: { path: string; before: string; index: number; role: FileRole }[] = []
  let role: FileRole
  const pattern =
    /[「“"'`]([^「」“”"'`\r\n]{1,240}?\.[a-zA-Z][a-zA-Z0-9]{0,12})[」”"'`]|[\p{L}\p{N}_./-]{1,240}?\.[a-zA-Z][a-zA-Z0-9]{0,12}(?![\w/-]|\.[\p{L}\p{N}_/-])/gu
  for (const m of text.matchAll(pattern)) {
    if (refs.length >= 32) break
    let path = m[1] ?? m[0]
    if (!m[1]) {
      const last = refs.at(-1)
      if (last && /^[」”"'\x60]?\s*$/u.test(text.slice(last.index + last.path.length, m.index))) {
        const separated = path.replace(/^(?:以及|还有|和|与|及)(?=[^./])/u, '')
        if (separated !== path && !exists?.(path)) path = separated
      }
      path = path.replace(
        /^(?:请)?(?:不需要|不要|不用|不必|无需|禁止|不许|别|不)(?:写回|修改|编辑|更新|替换|改动?|动|覆盖|生成|输出)(?=[^./])/u,
        '',
      )
      // Only strip an instruction prefix. Conjunctions inside a name or
      // subdirectory (和平/交付与验收.md) are ordinary path characters.
      path = path.replace(/^[^./]*?(?:写回|另存为|保存为|输出为|命名为|写到|写成|整理成)(?=[^./])/u, '')
      path = path.replace(
        /^(?:请|帮我|再|先|然后|并|分别|直接|同时|请你|我想|把|将)*(?:写回|修改|编辑|更新|替换|生成|新建|创建|导出|保存为?|产出|输出为?|交付|写入|另存为?|命名为?|读取|根据|参考|按照?|依据|参照|使用|从|用|把|将|以)(?=[^./])/u,
        '',
      )
    }
    if (path.startsWith('.') || path.startsWith('/') || path.includes('..')) continue
    const index = m.index! + m[0].indexOf(path)
    const last = refs.at(-1)
    const before = text.slice(last ? last.index + last.path.length : 0, index)
    const after = text.slice(index + path.length)
    // An explicit verb starts a new list. "Read A, change B and C, export
    // D" can describe three kinds of file within the same user message.
    const clause = before.split(/[。；;\n]/u).at(-1)!
    if (clause !== before) role = undefined
    const verbs = editInstruction(clause).match(
      /(?:不要|不用|不必|无需|禁止|不许|(?<!分)别)\s{0,8}(?:改动?|动|覆盖)|(?:不要|不用|不必|无需|禁止|不许|(?<!分)别|do not |don't )?\s{0,8}(?:写回|修改|编辑|更新|替换|原地|直接改|生成|写出|另存|输出|新建|建立|创建|保存|导出|交付|产出|取回|命名|写入|写到|写成|整理成|制作|作为结果|返回|得到|只读|只看|对照|参照|来自|只用|参考|读取|依据|按照?|根据|输入|附上|使用|用|以(?!及)|把|将|\b(?:write back|save|create|export|write|deliver|output|produce|generate|update|modify|edit|from|using|read|input|based on)\b)/giu,
    )
    const v = verbs?.at(-1)?.trim()
    if (v) {
      if (/^(?:不要|不用|不必|无需|禁止|不许|别|do not |don't )/iu.test(v)) role = 'exclude'
      else if (
        /^(?:只读|只看|对照|以|参照|来自|只用|参考|读取|依据|按照?|根据|用|使用|输入|附上|read|input|using|based on|from)$/iu.test(
          v,
        )
      )
        role = 'input'
      else if (
        /^(?:写回|修改|编辑|更新|替换|原地|直接改|把|将|write back|update|modify|edit)$/iu.test(v)
      )
        role = 'original'
      else role = 'output'
    } else if (/[，,]/u.test(clause) && !/^[」”"'\x60\s，,、和与及]+$/u.test(clause)) role = undefined
    if (
      /^[」”"'\x60]?\s*(?:只读|仅供参考|作为依据|是参考|原样(?:保存|保留|存档)|保持原样|不要(?:修改|改动|更改|编辑|更新|替换))/u.test(
        editInstruction(after.slice(0, 64)),
      ) &&
      role !== 'output'
    )
      role = 'input'
    if (/^[」”"'\x60]?\s*(?:作为|为)(?:唯一)?(?:输出|结果|成品|交付物)/u.test(after)) role = 'output'
    if (/^[」”"'\x60]?\s*(?:这份)?原件/u.test(after) && role === 'output') role = 'original'
    refs.push({ path, before, index, role })
  }
  return refs
}

// A path segment or numeric suffix alone cannot identify a cited file.
export function mentions(text: string, value: string) {
  if (!value) return false
  let i = text.indexOf(value)
  while (i !== -1) {
    const head = text[i - 1] ?? '',
      end = i + value.length,
      tail = text[end] ?? ''
    if (
      !/[\w./\\-]/.test(head) &&
      !/[\w/\\-]/.test(tail) &&
      !(tail === '.' && /\w/.test(text[end + 1] ?? ''))
    )
      return true
    i = text.indexOf(value, i + 1)
  }
  return false
}
