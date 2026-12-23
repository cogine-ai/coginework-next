import { arr, obj, oneOf, opt, str, bool } from '@earendil-works/pi-schema'
import { defineTool } from '@earendil-works/pi-durable'
import { comparators, summarize, differences } from '../../protocol/judgments.ts'
import type { Work } from '../work.ts'
import { acceptedTurn } from '../files/actions.ts'
import { jobFor } from './bindings.ts'
import { recordDecisions } from './judgments.ts'

const id = str({ minLength: 1, maxLength: 160 })
const name = str({ minLength: 1, maxLength: 80 })
const note = str({ minLength: 1, maxLength: 220 })
const threshold = obj({
  column: name,
  op: oneOf(comparators),
  value: name,
  yes: name,
  no: name,
  exceptions: opt(arr(obj({ id, group: name, reason: opt(note) }), { maxItems: 100 })),
})
export function decisionTool(work: Work) {
  return defineTool({
    name: 'record_decisions',
    description:
      '逐行分类及比较。source 填已读表名或 ID，key 为唯一标识列，默认第一列。规则二选一。单列阈值用 rule（value 字符串，yes/no 填实际组名，exceptions 覆盖例外），否则 items 逐条给判断及理由，可只补缺项。basis 仅用于另读的规则文件，使用 AGENTS.md 就省略。heading 逐字抄用户要求在答复开头展示的那一行，禁止填表格列名。total 是金额列名。主机自动算小计和与上次的双向变化。仅无上次记录时用 previousRule 和旧版材料。清单就是全部交付时传 final=true，可省去下一次请求。',
    parameters: obj({
      final: opt(bool()),
      source: id,
      key: opt(name),
      sheet: opt(name),
      total: opt(name),
      basis: opt(id),
      heading: opt(note),
      rule: opt(threshold),
      items: opt(
        arr(obj({ id, group: name, reason: note, uncertain: opt(note) }), {
          minItems: 1,
          maxItems: 500,
        }),
      ),
      previousRule: opt(threshold),
      previousBasis: opt(id),
      previousSource: opt(id),
    }),
    executionMode: 'sequential',
    replay: 'safe',
    async execute(args, api, ctx) {
      const job = await jobFor(api, ctx)
      const turn = acceptedTurn(work, job)
      const list = recordDecisions(work.db, turn, args, true)
      work.progress(job, (t) => {
        if (t.revision !== turn.revision) return
        t.judgments = list
        delete t.decisionGap
      })
      const uncertain = list.current.rows.filter((r) => r.uncertain).map((r) => r.id)
      const counts = summarize(list.current)
      const text = list.missing.length
        ? '只补缺少的记录 ' + list.missing.slice(0, 40).join('、')
        : list.gap ||
          (uncertain.length
            ? '需核实 ' + uncertain.slice(0, 24).join('、')
            : '判定已记录，主机直接展示清单。无需再写一版。')
      // Pi only ends a round if *every* call agrees. Leave open work,
      // missing information and follow-up actions to the agent.
      const ready =
        args.final &&
        !turn.required &&
        !turn.expected?.length &&
        !turn.originals?.length &&
        !turn.goal &&
        !turn.method &&
        !turn.skill &&
        !list.gap &&
        !list.missing.length &&
        !uncertain.length &&
        !list.previous?.rows.some((r) => r.uncertain)
      return {
        control: ready ? { terminate: true } : undefined,
        output: [
          {
            type: 'text' as const,
            text:
              text +
              (args.heading && !list.current.heading ? '已略去没有原文依据的可选标题。' : '') +
              '\n' +
              JSON.stringify({
                rows: list.current.rows.length,
                groups: counts.groups.slice(0, 30),
                changes:
                  list.previous && !list.missing.length
                    ? differences(list.previous, list.current).length
                    : undefined,
              }),
          },
        ],
      }
    },
  })
}
