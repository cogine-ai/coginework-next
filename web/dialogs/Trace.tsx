import { useEffect, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import type { Diagnostics, Finding, Source } from '../../src/protocol/diagnostics.ts'
import { deliverables } from '../../src/protocol/delivery.ts'
import { useDesk } from '../context.ts'
import { client, message } from '../state/session.ts'
import { Spinner, IconButton, statusName } from '../ui.tsx'
import { Page } from './Page.tsx'
import '../styles/trace.css'

const status = { ...statusName, stopping: '正在停止', queued: '排队中', removed: '已移出队列' }
const via: Record<Source, string> = {
  local: '本机',
  remote: '远程设备',
  channel: '渠道',
  schedule: '计划',
  goal: '目标续跑',
  mcp: 'MCP',
  acp: '编辑器',
}
const actions: Record<string, string> = {
  'task.start': '新任务',
  'task.send': '发送',
  'task.rerun': '从此处重做',
  'run.retry': '重试',
  'queue.hold': '更新暂存',
  'queue.edit': '调整排队内容',
  'queue.send': '立即发送',
  'queue.remove': '移出队列',
  'run.stop': '停止',
  'request.respond': '处理提问或确认',
  'run.revise': '补充要求',
  'goal.continue': '继续目标',
  'schedule.run': '执行计划',
  'effect.resolve': '人工核对外部操作',
  'original.commit': '确认原件变更',
  'original.accept': '接受副本',
  'original.refresh': '按新资料重算',
  'target.dismiss': '取消待办',
  'artifact.undo': '撤销修改',
}
const tools: Record<string, string> = {
  write_document: '写文档',
  run_skill: '运行技能程序',
  record_decisions: '逐项核对',
  more_tools: '按需选用工具',
  fill_pdf: '填写 PDF 表单',
  summarize_table: '复算表格',
  check_delivery: '核对交付依据',
  compare_states: '还原前后状态',
  compare_lists: '比对两份清单',
  calculate: '复算数值',
  find_methods: '查询已存方法',
  respond_notes: '回应批注',
  try_page: '试用互动页',
  ask_user: '向你提问',
  inspect_window: '读取窗口',
  act_on_window: '操作并读回',
  handoff_window: '人工接管',
  delegate_research: '委派查证',
  read_material: '读取资料',
  mcp_read_many: '批量查询',
  edit_document: '局部修改',
  use_document: '核对已有成果',
  create_poster: '制作海报',
  create_cut: '制作短片',
  recall: '查询历史',
  workspace_files: '查找文件',
  extension: '调用扩展',
}
function describe(e: Finding): [string, string?] {
  switch (e.kind) {
    case 'received':
      return ['主机收到要求', via[e.via] + (e.queued ? ' · 进入队列' : '')]
    case 'command':
      return [(actions[e.action] ?? e.action) + ' · 已记录', via[e.via] + ' · ' + e.reference]
    case 'start':
      return [e.local ? '开始本机处理' : '开始准备模型与资料']
    case 'joined':
      return [e.resumed ? '重新连接已有运行' : 'Pi 接收本轮输入']
    case 'text':
      return [
        e.via === 'recovered'
          ? '恢复后读到回答文字'
          : e.via === 'result'
            ? '随最终结果收到文字'
            : '主机首次看到回答文字',
      ]
    case 'step':
      return [
        (tools[e.tool] ?? e.tool) +
          ' · ' +
          { running: '开始', done: '完成', error: '出错', waiting: '等待' }[e.state],
        e.reference,
      ]
    case 'waiting':
      return [
        e.reason === 'question'
          ? '等待补充信息'
          : e.reason === 'permission'
            ? '等待操作确认'
            : '等待核对',
      ]
    case 'applied':
      return ['本轮已采用补充要求']
    case 'repair':
      return ['尚未产出指定文件，追加一次生成机会']
    case 'end':
      return [
        status[e.state],
        e.verified === undefined ? undefined : e.verified ? '指定文件已经核对' : '指定文件未核实',
      ]
    case 'effect':
      return [
        '外部操作 · ' +
          {
            issued: '已发出',
            queued: '服务排队中',
            unknown: '待核对',
            denied: '确认未执行',
            rejected: '服务拒绝，未执行',
            confirmed: '已确认',
          }[e.state],
        e.reference,
      ]
    case 'output':
      return ['保存成果 · 第 ' + e.version + ' 版', e.tag + ' · ' + e.reference]
    case 'copy':
      return [
        '写入目录 · ' +
          { saved: '成功', failed: '失败', same: '已有相同文件', writing: '写入中', unknown: '待核对' }[
            e.state
          ],
        '第 ' + e.version + ' 版 · ' + e.reference,
      ]
    case 'delivery':
      return [
        '渠道' +
          { answer: '回复', file: '附件', question: '问题' }[e.item] +
          ' · ' +
          {
            pending: '待发送',
            sending: '发送中',
            declined: '被拒绝',
            unknown: '待核对',
            sent: '已确认',
            detached: '已取消',
          }[e.state],
        [e.version ? '第 ' + e.version + ' 版' : '', e.sends + ' 次发送', e.manual ? '人工核对' : '']
          .filter(Boolean)
          .join(' · '),
      ]
  }
}
const duration = (n?: number) =>
  n === undefined
    ? '—'
    : n < 1000
      ? n + ' ms'
      : n < 60000
        ? (n / 1000).toFixed(1) + ' 秒'
        : Math.floor(n / 60000) + ' 分 ' + Math.floor((n % 60000) / 1000) + ' 秒'
function help(d: Diagnostics) {
  if (d.source === 'history' || d.source === 'import')
    return '这是保留下来的历史内容，没有在当前任务里重新执行。'
  if (d.source === 'untracked') return '此轮没有完整的阶段记录。只能核对仍然保留的成果和回执。'
  if (d.events.some((e) => e.kind === 'effect' && e.state === 'unknown'))
    return '外部操作可能已发生。先查目标系统，再回到任务里核对，避免重复执行。'
  if (d.events.some((e) => e.kind === 'delivery' && (e.state === 'unknown' || e.state === 'declined')))
    return '有渠道交付尚未确认，请在「渠道」中核对收件方记录。'
  if (d.correction === 'missed')
    return d.status === 'failed' || d.status === 'stopped'
      ? '有补充未完成。重试会带上本轮全部补充和资料。'
      : '有补充没有赶上这次执行。请检查结果，必要时作为新消息发送。'
  if (d.status === 'waiting') return '有 ' + d.pending + ' 项待处理。回到对话补充信息或确认操作。'
  if (d.status === 'queued') return '尚未开始执行。当前工作结束且队列恢复后才会开始。'
  if (d.status === 'failed') return '请查看对话中的错误提示。重试会保留本次记录。'
  if (d.status === 'stopped') return '本次运行已停止。已发生的操作和已生成的文件仍保留。'
}
function download(report: Diagnostics) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = 'run-' + report.turnId + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
function List({ report: d }: { report: Diagnostics }) {
  const hint = help(d)
  return (
    <>
      <div className="run-timing">
        <div>
          本次耗时<strong>{duration(d.elapsedMs)}</strong>
        </div>
        <div>
          等到首段文字<strong>{duration(d.firstTextMs)}</strong>
        </div>
        <div>
          首次操作完成<strong>{duration(d.firstActionMs)}</strong>
        </div>
        <div>
          开始前排队<strong>{duration(d.queueMs)}</strong>
        </div>
        {d.decisions !== undefined && (
          <>
            <div>
              首份可核对结果<strong>{duration(d.firstEvidenceMs)}</strong>
            </div>
            <div>
              重复失败<strong>{d.repeatedFailures} 次</strong>
            </div>
            <div>
              重复间隔合计<strong>{d.repeatedFailures ? duration(d.repeatedWaitMs) : '—'}</strong>
            </div>
            <div>
              人工决定<strong>{d.decisions} 次</strong>
            </div>
          </>
        )}
      </div>
      {d.required && <small>指定交付 · {deliverables[d.required].label}</small>}
      {hint && <p className="trace-hint">{hint}</p>}
      {d.limited && <small>已省略部分记录，最多显示 200 条。</small>}
      <ol className="run-events">
        {d.events.map((e, i) => {
          const [title, detail] = describe(e)
          return (
            <li key={i}>
              <time title={new Date(e.at).toLocaleString()}>
                {new Date(e.at).toLocaleTimeString('zh-CN', { hour12: false })}
              </time>
              <span>
                {title}
                {detail && <small>{detail}</small>}
              </span>
              {e.attempt && d.attempt > 1 && <small>第 {e.attempt} 次</small>}
            </li>
          )
        })}
      </ol>
      <small className="muted">
        时间以主机观察为准，缺失值用横线表示。耗时包括等待确认的时间。首份可核对结果包括读取的原文、检索命中、逐项判断或生成的文件。重复间隔只计条件相同且连续失败的两次记录之间的时间。人工决定按已收到的回答、确认、撤销、重算或取消待办计数。导出的
        JSON 包含任务编号、阶段和状态，不含消息、路径或工具参数。
      </small>
      <button className="secondary" onClick={() => download(d)}>
        <Download />
        下载运行记录
      </button>
    </>
  )
}
export default function Trace() {
  const { modalTurn, item } = useDesk()
  const taskId = item?.task.id
  const [data, set] = useState<Diagnostics>()
  const [error, warn] = useState('')
  const [refresh, reload] = useState(0)
  useEffect(() => {
    if (!taskId || !modalTurn) return
    const ac = new AbortController()
    void client
      .diagnostics(taskId, modalTurn, ac.signal)
      .then((d) => {
        if (!ac.signal.aborted) {
          warn('')
          set(d)
        }
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(message(e))
      })
    return () => ac.abort()
  }, [modalTurn, taskId, item?.cursor, refresh])
  const report = data?.turnId === modalTurn && data?.taskId === taskId ? data : undefined
  return (
    <Page title="运行记录">
      <div className="line">
        <strong>
          {report ? status[report.status] + ' · 第 ' + report.attempt + ' 次尝试' : '读取记录'}
        </strong>
        <span className="push" />
        <IconButton label="刷新运行记录" onClick={() => reload((n) => n + 1)}>
          <RefreshCw />
        </IconButton>
      </div>
      {error && <p className="error">{error}</p>}
      {report ? <List report={report} /> : !error && <Spinner />}
    </Page>
  )
}
