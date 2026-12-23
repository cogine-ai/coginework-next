import { defineTool } from '@earendil-works/pi-durable'
import { obj, str, arr, opt } from '@earendil-works/pi-schema'
import { editionOf } from '../../protocol/delivery.ts'
import type { Calculation, Turn } from '../../protocol/views.ts'
import { correctionsOf } from '../../protocol/revisions.ts'
import { openedFiles } from '../files/inputs.ts'
import { check, WorkError } from '../errors.ts'
import { readResource } from '../files/resources.ts'
import { artifactsFor } from '../queries.ts'
import type { Work } from '../work.ts'
import type { Store } from '../store.ts'
import { jobFor } from './bindings.ts'
import { openPreparation } from './preparation.ts'
import { decisions } from './records.ts'
import { aggregateGap } from './json-receipt.ts'
import { compute, badEquation, numberReader, numberLocation } from './arithmetic.ts'

import { pageSource } from '../files/page-source.ts'

export function numericMaterial(text: string, html = false) {
  return /\d(?:[.,]\d+)?\s*(?:[×÷%％]|元|折|小时|分钟|每|kg\b|USD\b|件\/)|[¥￥$]\s*\d/iu.test(
    html ? pageSource(text).text : text,
  )
}

export function likelyNumbers(t: Turn) {
  const raw = [t.text, ...correctionsOf(t).map((c) => c.text)].join('\n')
  const text = /<(?:html|style|script|!doctype)\b/i.test(raw) ? pageSource(raw).text : raw
  return /(?:\d[\d.:]*\s*[+*×÷%]|[算价率]|合计|总[计数额和长]|时[长段]|起止|累计|费用|支出|计费|工时|优惠|总共|calculate|budget|totals?|duration|elapsed|quantity|subtotal|hourly|price)/i.test(
    text.replace(
      /(?:width|height|opacity|zoom|宽(?:度)?|高(?:度)?|不透明度|缩放)(?:\s|[:：为是设成调到都]){0,12}\d+(?:\.\d+)?\s*[%％]/giu,
      '',
    ),
  )
}

function quotations(db: Store, turn: Turn) {
  const rows: { name: string; resourceId?: string; text: string }[] = []
  // A live document can be read again after a price changes. Resolve quotes
  // against the latest opened material just as the user and the reviewer do.
  let remaining = 3_000_000
  for (const ref of openedFiles(db, turn)) {
    const resourceId = ref.id
    if (
      ref.size > remaining ||
      !(ref.mime.startsWith('text/') || /\.(?:jsonl?|md|csv|tsv|ya?ml|txt)$/i.test(ref.name))
    )
      continue
    if (
      db.list(
        'links',
        "AND parent=? AND state='result' AND json_extract(body,'$.resourceId')=? LIMIT 1",
        turn.taskId,
        resourceId,
      ).length
    )
      continue
    remaining -= ref.size
    rows.push({ resourceId, name: ref.path ?? ref.name, text: readResource(db, ref).toString('utf8') })
  }
  rows.push(
    ...correctionsOf(turn)
      .map((c) => ({ name: '用户更正', text: c.text }))
      .reverse(),
    { name: '用户要求', text: turn.text },
    // A clicked caption is an assistant proposal, not an independent source
    // for its figures. A free-text answer can supply new input.
    ...decisions(turn)
      .filter((f) => !f.context.selected)
      .map((f) => ({ name: f.name, text: f.text })),
  )
  return rows
}
export function calculationTool(work: Work) {
  return defineTool({
    name: 'calculate',
    description:
      '批量复算或逐项比较。expression 填纯数字算式，支持 +-*/、百分比、括号、比较（多个比较可用 and 或 or，and 优先）、sum/min/max/ceil/floor/round 以及 hours(09:00,11:30)。可附 quotes 原文。试算候选时不填 file 和 at。确定交付字段后，file 填成果名，at 填 JSON 指针如 /amount 或唯一文字模板如 合计 {value} 元。汇总和每条明细须分清，核对用户实际要的字段。',
    parameters: obj({
      items: arr(
        obj({
          label: str({ minLength: 1, maxLength: 100 }),
          expression: str({ minLength: 1, maxLength: 320 }),
          unit: opt(str({ maxLength: 24 })),
          quotes: opt(arr(str({ minLength: 2, maxLength: 180 }), { maxItems: 6 })),
          file: opt(
            str({ minLength: 1, maxLength: 220, description: '仅核对交付文件时填成果名。试算不填。' }),
          ),
          at: opt(
            str({
              minLength: 1,
              maxLength: 240,
              description: '只和 file 同时用。核对点为 JSON 指针或含 {value} 的原文模板。',
            }),
          ),
        }),
        { minItems: 1, maxItems: 48 },
      ),
    }),
    replay: 'safe',
    executionMode: 'sequential',
    async execute({ items }, api, ctx) {
      const job = await jobFor(api, ctx),
        turn = work.current(job)
      check(turn, 'stale', '本轮已结束。')
      const preparing = openPreparation(turn)
      const refs = items.some((i) => i.quotes?.length) ? quotations(work.db, turn) : []
      const issues: string[] = []
      const results: Calculation[] = []
      const unbound: string[] = []
      for (const { quotes, at, file, ...item } of items) {
        try {
          const value = compute(item.expression)
          const predicate = value === 'false' || value === 'true'
          check(
            !file || (at && !predicate),
            'bad_field',
            '核对成果数字需要 file、at 和数值算式。试算候选或判断条件时省略 file 和 at。',
          )
          if (file && at) numberLocation(at)
          const sources = quotes?.map((quote) => {
            const ref = refs.find((r) => r.text.includes(quote))
            check(
              ref,
              'missing_quote',
              '找不到连续原文「' + quote + '」。请核对材料或省略引文，仅试算。',
            )
            return { name: ref.name, resourceId: ref.resourceId, quote }
          })
          // At is sometimes an improvised column label during comparison.
          // Without a file it identifies no delivery, including earlier bindings.
          if (!file && at) unbound.push(item.label)
          results.push({
            ...item,
            ...(predicate ? { unit: undefined } : {}),
            value,
            sources,
            ...(file && at ? { file, at } : {}),
            ...(preparing ? { duringPreparation: true as const } : {}),
          })
        } catch (e) {
          if (!(e instanceof WorkError)) throw e
          issues.push(item.label + ' · ' + e.message)
        }
      }
      if (issues.length) {
        const samples = results.slice(0, 12).map((r) => r.label + ' → ' + r.value + (r.unit ?? ''))
        throw new WorkError(
          'bad_calculations',
          '本批未登记。' +
            issues.slice(0, 3).join('。') +
            (samples.length ? '\n其余项目的试算值（未核对文件）\n' + samples.join('\n') : ''),
        )
      }
      // A correction can move an unresolved check, but cannot move one
      // that already points at a readable (possibly wrong) value.
      const repair =
        turn.calculationRepair === turn.revision && results.some((c) => c.at)
          ? calculationIssue(work.db, turn, '')?.unresolved
          : undefined
      work.progress(job, (row) => {
        check(row.revision === turn.revision, 'stale', '要求已有变化，请重新核对。')
        const key = (c: Calculation) => JSON.stringify(c.file ? [c.file, c.at] : [c.label])
        const all = new Map(row.calculations?.map((c) => [key(c), c]))
        for (const c of results) {
          if (
            repair &&
            c.file === repair.file &&
            c.label === repair.label &&
            c.expression === repair.expression
          )
            all.delete(key(repair))
          all.set(key(c), c)
        }
        check(
          all.size <= 96 && JSON.stringify([...all.values()]).length <= 48000,
          'too_many_checks',
          '本轮算式过多，请分批提交。',
        )
        row.calculations = [...all.values()]
      })
      return {
        output: [
          {
            type: 'text' as const,
            text:
              (preparing
                ? '等待期间的试算。算式成立不代表取值适用。回看原文，排除已失效或不再可用的量；不要推算未要求的指标。只说明可核实的准备结果。\n'
                : '算式复算结果。请核对取值、单位与所有限制，引用仅证明原文存在。\n') +
              (unbound.length
                ? '仅试算，未提供 file，这些项目的 at 不会用于核对成果。' +
                  JSON.stringify(unbound) +
                  '。需要核对文件时再同时填写 file 和 at。\n'
                : '') +
              results
                .map(
                  (c) =>
                    c.label +
                    ' · ' +
                    c.expression +
                    ' → ' +
                    c.value +
                    (c.unit ?? '') +
                    (c.at ? ' · 交付时核对 ' + c.file + ' ' + c.at : ''),
                )
                .join('\n'),
          },
        ],
      }
    },
  })
}

export function questionGap(a: Record<string, unknown>) {
  const problem = badEquation(
    [
      String(a.question ?? ''),
      ...(Array.isArray(a.fields)
        ? a.fields.flatMap((f) => [f?.prompt, ...(Array.isArray(f?.choices) ? f.choices : [])])
        : []),
    ].join('\n'),
  )
  if (problem) return '请先更正提问中的算式「' + problem.claim + '」，复算为 ' + problem.expected + '。'
}

export type CalculationProblem = { reason: string; claim?: string; unresolved?: Calculation }
export function calculationIssue(db: Store, t: Turn, reply: string): CalculationProblem | undefined {
  const explicit = badEquation(reply)
  if (explicit)
    return {
      claim: explicit.claim,
      reason: '答复中的「' + explicit.claim + '」复算为 ' + explicit.expected + '。',
    }
  const rows = t.calculations ?? []
  const bound = rows.filter((c) => c.file && c.at)
  if (!bound.length && !rows.length && !likelyNumbers(t)) return
  const files = artifactsFor(db, t.taskId, [t.id]).flatMap((a) => {
    const e = a.editions.at(-1)
    return e && editionOf(e, t) ? [{ id: a.id, res: e.resource, name: a.name }] : []
  })
  const contents = new Map<string, ReturnType<typeof numberReader>>()
  let budget = 3_000_000
  const failedBatch =
    !rows.length &&
    t.steps.slice(t.revisedAfterStep ?? 0).some((s) => s.name === 'calculate' && s.status === 'error')
  let unverified = false
  let aggregate: string | undefined
  const targets = t.expected?.filter((f) => f.state !== 'cancelled')
  for (const { id, name, res } of files) {
    if (res.size > budget || !/\.(md|txt|json|csv|tsv|markdown)$/i.test(res.name)) continue
    budget -= res.size
    let body: string
    try {
      body = readResource(db, res)
        .toString('utf8')
        .replace(/^\uFEFF/, '')
    } catch {
      continue
    }
    contents.set(res.id, numberReader(body))
    if (failedBatch && /\d/.test(body)) unverified = true
    if (
      targets?.length === 1 &&
      !targets[0]!.program &&
      targets[0]!.name === name &&
      /\.json$/i.test(name)
    ) {
      aggregate = aggregateGap(
        correctionsOf(t).at(-1)?.text ?? t.text,
        name,
        body,
        bound.filter((c) => c.file === id || c.file === name).map((c) => c.at!),
      )
    }
    if (/\.(md|txt|markdown)$/i.test(res.name)) {
      const bad = badEquation(body)
      if (bad)
        return {
          claim: bad.claim,
          reason: res.name + ' 中的「' + bad.claim + '」复算为 ' + bad.expected + '。',
        }
    }
  }
  for (const row of bound) {
    const matches = files.filter((f) => f.name === row.file || f.id === row.file)
    const read = matches.length === 1 && contents.get(matches[0]!.res.id)
    const where = row.file + ' · ' + row.at
    if (!read) return { reason: '请核对 ' + where + '，没有找到本轮唯一可读的成果版本。' }
    try {
      const found = read(row.at!)
      const expected = compute(row.expression)
      if (found !== expected)
        return {
          claim: found,
          reason:
            where +
            ' 实际为 ' +
            found +
            '，按「' +
            row.expression +
            '」复算为 ' +
            expected +
            (row.unit ?? '') +
            '。',
        }
    } catch {
      return {
        unresolved: row,
        reason:
          where +
          ' 未读到唯一可比较的数值。请核对成果和定位方式。若只需纠正位置，用原来的 label「' +
          row.label +
          '」和同一算式指明真实位置。',
      }
    }
  }
  if (aggregate) return { reason: aggregate }
  if (unverified)
    return {
      reason:
        '本轮的计算请求均未成功，文件里的数字还没有得到核对。请先用 calculate 只传 label 和 expression 试算。按原始数据计算实际值，区分约束和结果。需要核对具体位置时再同时传 file 和 at。',
    }
}

// Difference of two bags, not sets. Keep expression of the original keys,
// casing, leading zeroes and the order of unmatched occurrences.
export function listDifference(expected: string[], actual: string[]) {
  const subtract = (from: string[], against: string[]) => {
    const count = new Map<string, number>()
    for (const value of against) count.set(value, (count.get(value) ?? 0) + 1)
    return from.filter((value) => {
      const n = count.get(value)
      if (!n) return true
      count.set(value, n - 1)
      return false
    })
  }
  return { missing: subtract(expected, actual), extra: subtract(actual, expected) }
}
export function listComparisonTool(work: Work) {
  const list = arr(str({ minLength: 1, maxLength: 160 }), { maxItems: 256 })
  return defineTool({
    name: 'compare_lists',
    description:
      '核对两份已筛选的清单。expected 是应有的基准，actual 是实际观察到的结果。每项原样填一个编号或名称，区分大小写，重复项逐个抵扣。返回实际比基准缺少和多出的条目。',
    parameters: obj({ expected: list, actual: list }),
    replay: 'safe',
    async execute({ expected, actual }, api, ctx) {
      const turn = work.current(await jobFor(api, ctx))
      check(turn, 'stale', '本轮已结束。')
      const instruction = correctionsOf(turn).at(-1)?.text || turn.text
      const scope = instruction.length > 480 ? '…' + instruction.slice(-460) : instruction
      check(
        [...expected, ...actual].every((s) => s.trim()) &&
          JSON.stringify([expected, actual]).length <= 12000,
        'bad_list',
        '请去掉空项，长清单按相同范围分段。',
      )
      const { missing, extra } = listDifference(expected, actual)
      return {
        ...(JSON.stringify([missing, extra]).length <= 2048
          ? { details: { revision: turn.revision, missing, extra } }
          : {}),
        output: [
          {
            type: 'text' as const,
            text: [
              '按提交的两份清单复算，应有 ' + expected.length + ' 项，实有 ' + actual.length + ' 项。',
              '实际缺少（应有而实无） ' + JSON.stringify(missing),
              '实际多出（实有而应无） ' + JSON.stringify(extra),
              '请按原件核对方向。查证过程已在工作台留存。用户限定只给结果时，勿另附其他条目或解释。',
              '本轮要求摘录 ' + JSON.stringify(scope),
            ].join('\n'),
          },
        ],
      }
    },
  })
}
