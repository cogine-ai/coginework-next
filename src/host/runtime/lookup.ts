import type { Turn, WorkspaceLookup } from '../../protocol/views.ts'
import { correctionText } from '../../protocol/revisions.ts'

// Listing the names of the hits is different from inventorying the whole directory.
const inventory =
  /(?:全部|所有|完整|每个|每份|逐一|逐个)(?:的)?(?:文件名|文件清单|目录项)|(?:列出?|罗列|遍历)(?:此|本|该)?目录(?:结构|清单|列表)?(?:[，。、\s]|$)|(?:列全|列完)(?:文件名|目录)|\b(?:(?:every|all) file ?names?|directory listing|list (?:the )?directory)\b/i
export function preferOverview(request: string) {
  return (
    !inventory.test(request) &&
    /多少(?:个|份|条)?(?:文件|记录|材料)?|总数|检索范围|覆盖范围|\b(?:how many|count|coverage)\b/i.test(
      request,
    ) &&
    /正文|检索|搜索|编号|批号|包含|命中|\b(?:search|containing|contents?|matching)\b/i.test(request)
  )
}

// Only a request for exhaustive coverage makes a partial directory page a
// delivery condition. Looking up a known path or one example can stop early.
export function unfinishedLookup(turns: Turn[]) {
  const tasks = turns.map((t) => t.text + '\n' + correctionText(t))
  const request = tasks.join('\n')
  if (
    !/全部|所有|完整列|每一?[份条个]|逐[一份项]|无遗漏|逐个|查[遍清全]|总数|合计|汇总|\b(?:every|all|exhaustive|total|count)\b/i.test(
      request,
    )
  )
    return
  if (
    /只看(?:前|第)|不用查完|无需查[全遍]|不必全部|不再需要|只要一[条个份]|只[需列]举例|first page only/i.test(
      tasks.at(-1)!,
    )
  )
    return
  const groups = new Map<string, WorkspaceLookup[]>()
  for (const row of turns)
    for (const step of row.steps.slice(row.revisedAfterStep ?? 0)) {
      const l = step.lookup
      if (!l || step.status !== 'done') continue
      const k = JSON.stringify([l.mode, l.rootId, l.path, l.query, l.match])
      const earlier = groups.get(k)
      if (earlier?.[0]?.snapshot === l.snapshot) earlier.push(l)
      else groups.set(k, [l])
    }
  const relevant = [...groups.values()].reverse()
  const content = relevant.map((g) => g[0]!).filter((l) => l.mode === 'body')
  for (const pages of relevant) {
    const first = pages[0]!
    if (
      first.mode === 'names' &&
      !first.query &&
      !inventory.test(request) &&
      content.some(
        (l) =>
          l.rootId === first.rootId &&
          (!l.path || first.path === l.path || first.path.startsWith(l.path + '/')),
      )
    )
      continue
    let last: WorkspaceLookup | undefined
    let skipped = 0
    for (const l of pages.sort((a, b) => a.start - b.start)) {
      if (l.start > (last?.end ?? 0)) break
      if (last && last.end >= l.end) continue
      last = l
      for (const n of Object.values(l.skipped ?? {})) skipped += n
    }
    const scope = (first.path || '工作目录') + (first.query ? '「' + first.query + '」' : '')
    if (!last || last.end < first.total)
      return {
        detail:
          scope +
          ' 还没有查到末页，已查至 ' +
          (last?.end ?? 0) +
          ' / ' +
          first.total +
          '。请继续查找。',
        page: {
          tool: first.mode === 'names' ? 'workspace_files' : 'search_workspace',
          root: first.rootId,
          path: first.path || undefined,
          ...(first.mode === 'names'
            ? { search: first.query }
            : { query: first.query, match: first.match }),
          cursor: last?.next,
        },
      }
    if (skipped)
      return { detail: scope + ' 有未能检索的文件或目录，无法确认覆盖全部。请查看检索范围。' }
  }
}
