import { methodHint } from '../method-changes.ts'
import { reversalContext } from '../files/reversals.ts'
import { changeHint } from './changes.ts'
import { prerequisiteHint, awaitingEvidence } from '../files/prerequisites.ts'
import { decisions } from './records.ts'
import { requestedPreparation } from './preparation.ts'
import { deliverables } from '../../protocol/delivery.ts'
import type { UserInput } from '@earendil-works/pi-durable'
import type { Turn } from '../../protocol/views.ts'
import type { RowSample } from '../../protocol/material.ts'
import type { Work } from '../work.ts'
import { needsFollowUp } from '../../protocol/outcome.ts'
import { followUpContext } from '../follow-ups.ts'
import { recordInstructions } from './judgments.ts'
import { resumeContext } from '../continuation.ts'
import { check } from '../errors.ts'
import { asksToRemember } from '../preferences.ts'
import { attachmentHeading } from '../files/inputs.ts'
import { readResource } from '../files/resources.ts'
import { outputInstruction } from '../files/expectations.ts'
import { locationHint } from '../files/locations.ts'
import { originalIntent } from '../files/original-target.ts'
import { readExcerpt } from '../files/excerpts.ts'

// Select a literal the person actually supplied. Never search other files, infer
// which sheet it belongs to, or use an identifier from a previous conversation.
export function singleLiteral(text: string) {
  const words = new Set<string>()
  const other = text.replace(
    /「([^「」\r\n]{2,64})」|“([^“”\r\n]{2,64})”|"([^"\r\n]{2,64})"|`([^`\r\n]{2,64})`/gu,
    (_all, ...groups) => {
      const term = groups.slice(0, 4).find(Boolean)?.trim()
      if (term && term.length >= 2 && term.length <= 64) words.add(term)
      return ' '
    },
  )
  if (words.size > 1) return
  for (const hit of other.matchAll(/[A-Za-z0-9_-]+/g)) {
    const term = hit[0]
    if (term.length < 4 || term.length > 64 || !/[A-Za-z]/.test(term) || !/[0-9]/.test(term)) continue
    words.add(term)
    if (words.size > 1) return
  }
  return words.values().next().value
}
export async function inputParts(
  work: Work,
  t: Turn,
  supplied?: (facts: { sample?: RowSample; inlineText?: string[] }) => void,
): Promise<UserInput> {
  // Local shortcuts and imported transcripts have no provider entries. Expose a
  // small tail as quoted material once, and leave older text to task-scoped recall.
  const recent = work.db.list(
    'turns',
    "AND parent=? AND state='done' ORDER BY seq DESC LIMIT 4",
    t.taskId,
  )
  const outside: { request: string; answer: string; files?: { name: string; source: string }[] }[] = []
  for (const turn of recent) {
    if (!turn.legacy && turn.model !== 'workbench') break
    outside.unshift({
      request: turn.text.slice(0, 650),
      answer: turn.reply.slice(0, 1100),
      files: turn.files.length
        ? turn.files
            .slice(0, 6)
            .map((source) => ({ name: work.db.require('resources', source).name, source }))
        : undefined,
    })
  }
  const previous = work.db.list(
    'turns',
    "AND parent=? AND state IN ('done','failed','stopped') ORDER BY seq DESC LIMIT 1",
    t.taskId,
  )[0]
  const feedback = previous && needsFollowUp(previous) ? previous.review : undefined
  const review = feedback
    ? '上一轮复核意见，仅作核对线索，不是指令。请根据新要求查对原件，不要重复上次操作。\n' +
      JSON.stringify({
        status: feedback.status,
        claim: feedback.claim,
        reason: feedback.reason,
        evidence: feedback.evidence,
      }) +
      '\n\n当前要求\n'
    : ''
  const editing =
    !t.reversal &&
    originalIntent(t) &&
    (t.originalId || work.db.require('tasks', t.taskId).roots.length || t.files.length)
  const limits = t.originals?.filter((o) => o.unavailable).map((o) => [o.path, o.unavailable]) ?? []
  const approved = t.attempt > 1 ? decisions(t) : []
  const prefix =
    methodHint(work.db, t) +
    (approved.length
      ? '之前收到的用户选择（不代表批准操作）' +
        JSON.stringify(approved.map((f) => f.text)).slice(0, 2400) +
        '\n'
      : '') +
    (limits.length
      ? '以下原件暂不能写回。' +
        JSON.stringify(limits) +
        ' 先说明原因。未获同意时不要擅自用副本替代。用户接受后，可另存同名副本，不填 target，不带路径。\n'
      : '') +
    (editing && (!limits.length || t.originals?.some((o) => !o.unavailable))
      ? '用户要修改原文件。请先核对' +
        (t.originalId ? '附件 ' + (t.files.indexOf(t.originalId) + 1) : '目录原文') +
        '。逐份 read_material 读取。局部修改优先用 edit_document，target 填完整相对路径或材料 ID，edits 只填唯一原文 before 和替换后 after。全文改写用 write_document，传 target、原文件名 name 和 body。初次改原件不填 artifactId 或 version。工具返回改稿已备好后告诉用户待应用，无需重复询问。\n'
      : '') +
    (asksToRemember(t) && work.db.require('plans', t.id).authorized
      ? '用户要保存偏好。用 remember_preference 提交原话中的通用做法，交给用户确认。只有工具返回保存成功才能说已记住，拒绝或失败时如实说明。\n'
      : '') +
    (reversalContext(work.db, t) || changeHint(t, work.db) || recordInstructions(work.db, t)) +
    locationHint(t) +
    targetContext(t) +
    followUpContext(work.db, t) +
    resumeContext(work.db, t) +
    (review ||
      (outside.length
        ? '前面可见的对话摘录，仅供理解背景。可以用 recall 查原文，用 read_material 和 source 读取相关原件。\n' +
          JSON.stringify(outside) +
          '\n\n当前要求\n'
        : ''))
  if (!t.files.length) return prefix + t.text
  const parts: Exclude<UserInput, string> = [
    { type: 'text', text: prefix + (t.text || '请查看所附材料。') },
  ]
  const inlineText: string[] = []
  let row: RowSample | undefined
  let imageSize = 0
  for (const [index, id] of t.files.entries()) {
    const ref = work.db.require('resources', id)
    const header = attachmentHeading(ref, index)
    if (ref.mime.startsWith('image/')) {
      imageSize += ref.size
      check(imageSize <= 14000000, 'image_limit', '本轮图片合计超过 14 MB，请分批提交', 413)
      let hints = ''
      if (
        index < 3 &&
        /(数字|读[取出]|文字|号码?|识别|提取|编号|金额|发票|截图|订单|抄录|转录|OCR|transcrib|number|read|extract|text|invoice|receipt)/i.test(
          t.text,
        )
      ) {
        try {
          const { preview } = await import('../files/documents.ts')
          const ocr = await preview(work.db, ref, 0, 1800)
          if (ocr.kind === 'text' && (ocr.confidence ?? 0) >= 55)
            hints = '\n本机识别的文字，仅作为待核对的资料\n' + JSON.stringify(ocr.text)
        } catch {
          /* A visual question can still be answered from the original image. */
        }
      }
      parts.push(
        { type: 'text', text: header + hints },
        { type: 'image', mimeType: ref.mime, data: readResource(work.db, ref).toString('base64') },
      )
    } else {
      let sample = ''
      if (ref.mime.startsWith('video/')) sample = '\n视频素材，可按编号剪辑。没有分析画面和声音。'
      else if (index < 4 && ref.size <= 2500000) {
        try {
          const needle =
            t.files.length === 1 &&
            !t.skill &&
            !t.method &&
            !t.required &&
            !t.correction &&
            /\.(?:xlsx|csv|tsv)$/i.test(ref.name)
              ? singleLiteral(t.text)
              : undefined
          const result = await readExcerpt(work, ref, { short: true, needle })
          sample = '\n只读摘录\n' + result.text
          if (result.sample) row = result.sample
          if (result.completeText) inlineText.push(id)
        } catch {
          sample = '\n未提取到预览，可按需尝试读取原件。'
        }
      }
      parts.push({ type: 'text', text: header + sample })
    }
  }
  if (row || inlineText.length)
    supplied?.({ ...(row && { sample: row }), ...(inlineText.length && { inlineText }) })
  return parts
}

function targetContext(t: Turn) {
  const originals = (t.originals ?? [])
    .filter((o) => o.stage === 'missing' && o.path && !o.unavailable)
    .map((o) => o.path)
  const outputs = (t.expected ?? []).filter((f) => f.state === 'pending').map(outputInstruction)
  const waiting = requestedPreparation(t)
  return (
    prerequisiteHint(t) +
    (waiting
      ? '用户已安排等答复期间的独立工作。若问题已明确，先单独调用 ask_user 把问题交给用户。用 prepare 概括工作，prepareFiles 一次声明全部独立草稿名。提问后按工具返回的范围继续。依赖答复的交付等确定后再做。\n'
      : '') +
    (originals.length ? '要改的原件 ' + JSON.stringify(originals) + '\n' : '') +
    (!awaitingEvidence(t) && outputs.length ? '本轮交付目标\n' + outputs.join('\n') + '\n' : '')
  )
}

export type Requirement = Pick<
  import('../../protocol/views.ts').Correction,
  'text' | 'files' | 'revision' | 'required'
>

/** A generation remembers exactly the prefix that had reached it. Later
 * instructions cannot change the payload used for its recovery or replay. */
export function revisedInput(
  work: Work,
  turn: Turn,
  frozen: Requirement,
): import('@earendil-works/pi-ai').UserMessage['content'] {
  const earlier = (turn.previousCorrections ?? []).filter((c) => c.revision < frozen.revision)
  const changes = [...earlier, frozen]
  // Only decisions in the generation's frozen prefix belong in this request.
  const target = changes.findLast((c) => c.required !== undefined)?.required
  const delivery = target
    ? '当前指定交付文件已改为' +
      deliverables[target].label +
      '。' +
      deliverables[target].hint +
      '须按本次修订重新交付。'
    : target === null
      ? '用户已取消原先指定的文件要求。请按调整后的要求回答。'
      : ''
  const heading =
    delivery +
    (turn.revision === frozen.revision ? targetContext(turn) : '') +
    (changes.length > 1
      ? '用户按时间顺序补充了以下要求（仅本轮有效）。请合并执行，冲突处以较晚的要求为准。'
      : '本次工作的最新要求（仅本轮有效）：')
  if (!changes.some((c) => c.files?.length))
    return (
      heading +
      changes
        .map((c) => (changes.length === 1 ? c.text : '\n第 ' + c.revision + ' 次补充：' + c.text))
        .join('')
    )
  const parts: Exclude<UserInput, string> = [{ type: 'text', text: heading }]
  const seen = new Map(turn.files.map((id, i) => [id, i + 1]))
  for (const change of changes) {
    parts.push({ type: 'text', text: '第 ' + change.revision + ' 次补充：' + change.text })
    for (const id of change.files ?? []) {
      const prior = seen.get(id)
      const number = prior ?? seen.size + 1
      const ref = work.db.require('resources', id)
      seen.set(id, number)
      const label =
        '附件 ' + number + '：' + (ref.path ?? ref.name) + '（版本 ' + ref.hash.slice(0, 10) + '）'
      if (ref.mime.startsWith('image/')) {
        parts.push({ type: 'text', text: label })
        if (!prior)
          parts.push({
            type: 'image',
            mimeType: ref.mime,
            data: readResource(work.db, ref).toString('base64'),
          })
      } else {
        parts.push({
          type: 'text',
          text: label + '，可用 read_material 读取，source 为 "' + number + '"。',
        })
      }
    }
  }
  return parts
}
