import type { Job, Work } from '../work.ts'
import { editionOf } from '../../protocol/delivery.ts'
import { isPage } from '../../protocol/page.ts'
import { acceptedTurn } from '../files/actions.ts'
import { namedResults } from '../files/coediting.ts'
import { readResource } from '../files/resources.ts'
import { afterPageWrite } from './pages.ts'
import { tableProblem } from './table-check.ts'
import { jsonReceipt } from './json-receipt.ts'

// Only report observations of this turn's saved file. A proposal for a
// directory original has its own receipt and is never presented as applied.
export async function afterDocumentWrite(
  work: Work,
  job: Job,
  receipt: string,
  name: string,
  signal?: AbortSignal,
  artifactId?: string,
) {
  const response = (text: string) => ({ output: [{ type: 'text' as const, text }] })
  if (!isPage(name) && !/\.(?:json|csv|tsv)$/i.test(name)) return response(receipt)
  const files = artifactId
    ? [work.db.require('artifacts', artifactId)]
    : namedResults(work, job.taskId, name)
  const file = files.length === 1 ? files[0] : undefined
  const turn = acceptedTurn(work, job)
  if (!file || file.taskId !== turn.taskId || file.original || !editionOf(file.editions.at(-1)!, turn))
    return response(receipt)
  if (/\.[ct]sv$/i.test(name)) {
    const issue = tableProblem(work.db, turn, file)
    if (issue)
      return {
        ...response(
          receipt +
            '\n' +
            issue +
            ' 请用 select_rows mode=check 对照已读来源、全部条件和列顺序，再按反例修正。',
        ),
        control: { addTools: ['select_rows'] },
      }
    return response(receipt)
  }
  if (isPage(file.name)) return afterPageWrite(work, job, receipt, file, signal)
  try {
    const edition = file.editions.at(-1)!
    const body = readResource(work.db, edition.resource)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
    return response(receipt + '\n' + jsonReceipt(body, turn, file))
  } catch {
    return response(receipt + '\n已保存，但无法回读核对。请先读取这一版，勿重复新建。')
  }
}
