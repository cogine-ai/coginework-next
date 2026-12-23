import type { Remaining } from '../../src/protocol/views.ts'
import type { ActiveTask } from '../../src/protocol/activity.ts'
import { requestLabel as request } from '../../src/protocol/decisions.ts'
import {
  deliveryLabel as delivery,
  receiptLabel as receipt,
  readbackLabel as readback,
} from '../../src/protocol/outcome.ts'
import { coverage as observation } from '../../src/protocol/source.ts'
import { coverageText as snapshot } from '../../src/protocol/references.ts'
import { language, translation } from './language.ts'

// These helpers consume the host’s own state labels. They do not process
// conversation text, assistant responses, filenames or third-party data.
const english: Record<string, string> = {
  '当前主机处于离线模式，模型服务已停用。': 'Model providers are disabled while this host is offline.',
  '无法读取本机 models.json，请核对文件后重启。已有文件不会被覆盖。':
    'Can’t read models.json on the host. Check the file and restart. The current file won’t be overwritten.',
  需要你回复: 'Your reply is needed',
  服务已收件排队: 'Queued by the service',
  有外部操作尚未取得确定回执: 'An external action still needs confirmation.',
  '工作台未及时响应，成品已保存。': 'The workspace didn’t respond in time. The output was saved.',
  原单已核实: 'Original request verified',
  原操作仍需核对: 'Original action needs review',
  可以继续办理: 'Ready to resume',
  '已在对话中查回原单。': 'Original request retrieved in this conversation.',
  '请重新连接后查原单。': 'Reconnect to check the original request.',
  '服务离线，恢复后查原单。': 'Service offline. Check the original request when it reconnects.',
  '已将查回的原单交给后续工作。': 'Original request passed to the follow-up task.',
  '需重新连接，原操作没有确定回执。':
    'Reconnect to verify the original action. No definitive receipt yet.',
  '核对原操作的当前进度，不重新提交。':
    'Check progress on the original action without resubmitting it.',
  '已核对完成。': 'Completion verified.',
  '已停止等待原操作。': 'No longer waiting for the original action.',
  '已放弃自动查单，原操作仍需核对。':
    'Automatic checks stopped. The original action still needs verification.',
  '已放弃等待。': 'Stopped waiting.',
  '已接受查回的资料。': 'Retrieved material accepted.',
  '查验期间原单有变化，正在核对最新记录。':
    'The original changed during verification. Checking the latest record.',
  '上次查验被中断，未重复发起。': 'The last check was interrupted and hasn’t been repeated.',
  '已查回原单。请核对结果，或继续上次工作。':
    'Original request retrieved. Review the result or resume your work.',
  '已查回原单，回执与预期结果相符。':
    'Original request retrieved. The receipt matches the expected result.',
  '查回原单，仍未证实完成，不重复提交。':
    'Completion is still unconfirmed. The request hasn’t been resubmitted.',
  '已查回，原操作仍需手动核对。': 'Retrieved. Check the original action manually.',
  '工作台已离开这项任务，未完成试用。': 'The workspace left this task before the trial finished.',
  '当前没有正在查看这项任务的工作台。': 'No workspace has this task open.',
  '最后一次文档修改未保存，请核对最新版本后继续。':
    'The last edit wasn’t saved. Review the latest version before continuing.',
  '等待补齐交付依据，尚未出件。': 'Waiting for supporting evidence. No file has been created.',
  '已核对依据，尚未生成交付文件。': 'Evidence verified. No file has been generated yet.',
  请在主机或控制端回复: 'Reply on the host or a control device',
  请在主机确认: 'Confirm on the host',
  可在本机确认: 'Confirm on this device',
  外部服务排队中: 'Queued by external service',
  外部操作待核对: 'Check external actions',
  技能程序未成功交付: 'Skill program delivery failed',
  有外部操作未执行: 'Some external actions didn’t run',
  目标待你确认: 'Confirm the goal',
  等待继续查验: 'Waiting for further checks',
  工作部分完成: 'Work partially complete',
  原件已应用并读回: 'Original updated and verified',
  原件内容已一致: 'Original already matches',
  '已接受副本，原件未修改': 'Copy accepted. Original unchanged',
  已取消此项: 'Item canceled',
  '副本已备好，原件未修改': 'Copy ready. Original unchanged',
  已撤销写回: 'Update undone',
  原件待核对: 'Check original',
  '改稿已备好，原件待应用': 'Draft ready to apply',
  '已发出，等待回执': 'Sent, awaiting receipt',
  '服务已收件排队，尚未完成': 'Queued by service, not complete',
  '没有确定回执，请核对后再操作': 'Receipt unconfirmed. Verify before continuing',
  '服务明确拒绝，未执行': 'Rejected by service. No action taken',
  '已核对，未执行': 'Verified, not executed',
  已收到服务回执: 'Service receipt received',
  技能程序运行完成: 'Skill program finished',
  '技能程序未成功交付，请核对输入与运行环境': 'Skill program delivery failed. Check inputs and runtime',
  '程序执行情况待核对，请勿重复运行': 'Verify the program result before running it again',
  '请重新连接后查原操作，勿重复提交': 'Reconnect and check the original action without resubmitting',
  窗口回读与填写值一致: 'Window contents match the submitted values',
  '已触发操作并读回窗口，结果以页面回执为准':
    'Action triggered and window checked. Verify the on-page receipt',
  '先前请求被拒，后续提交已确认': 'Initial request rejected. Later submission confirmed',
  '人工已核对，确认执行': 'Execution manually confirmed',
  '已收到回执，仍需核对': 'Receipt received. Verification still needed',
}
export function stateLabel(value: string) {
  return language() === 'en' && Object.hasOwn(english, value) ? english[value]! : value
}
export const requestLabel = (...args: Parameters<typeof request>) => stateLabel(request(...args))
export const receiptLabel = (a: Parameters<typeof receipt>[0]) => stateLabel(receipt(a))
export function deliveryLabel(task: Parameters<typeof delivery>[0]) {
  if (language() !== 'en') return delivery(task)
  const text = delivery(task, {
    open: (n) => 'Originals to check: ' + n,
    processed: (n) => 'Files processed: ' + n,
  })
  return text && stateLabel(text)
}
export function readbackLabel(check: Parameters<typeof readback>[0]) {
  if (language() !== 'en') return readback(check)
  return (
    check.labels.join(', ') +
    ' · ' +
    {
      pending: 'No follow-up result yet',
      matched: 'Result matches expectations',
      different: 'Result differs from expectations',
    }[check.status]
  )
}
export function coverage(s: Parameters<typeof observation>[0]) {
  if (language() !== 'en') return observation(s)
  const content = {
    reference: 'Reference only. Body not read',
    body: 'Body returned',
    text: 'Material from tool',
    empty: 'No readable material',
  }
  const discussion = {
    absent: 'No discussion provided',
    some: 'Discussion on this page',
    empty: 'No comments on this page',
    unknown: 'Discussion coverage unknown',
  }
  return [
    content[s.content],
    s.discussion === 'absent' && s.content === 'text' ? '' : discussion[s.discussion],
    s.more && 'More content available',
    s.limited && 'Incomplete copy',
  ]
    .filter(Boolean)
    .join(' · ')
}
export function coverageText(s: Parameters<typeof snapshot>[0]) {
  if (language() !== 'en') return snapshot(s)
  const body = { available: 'Body available', empty: 'Body empty', unavailable: 'No body provided' }[
    s.body
  ]
  const replies = {
    empty: 'No comments',
    unavailable: 'Couldn’t read comments',
    read: 'Comments read: ' + s.comments,
    incomplete:
      'Partial comments: ' + s.comments + (s.expected !== undefined ? ' / ' + s.expected : ''),
  }[s.discussion]
  return [body, replies, s.item.kind === 'pull' && 'Inline reviews and checks not inspected']
    .filter(Boolean)
    .join(' · ')
}

export function activityDetail(item: ActiveTask) {
  if (language() !== 'en') return item.detail
  const detail = translation(item)?.detail
  if (detail) return detail
  if (item.kind === 'pending' || item.kind === 'reconcile')
    return item.detail && stateLabel(item.detail)
  return item.detail
}

export function remainingDetail(item: Remaining) {
  if (language() !== 'en' || item.kind === 'goal') return item.detail
  return translation(item)?.detail ?? stateLabel(item.detail)
}
export function activityTargets(item: ActiveTask) {
  return translation(item)?.targets ?? item.targets
}
