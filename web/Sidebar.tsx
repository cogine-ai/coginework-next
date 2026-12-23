import { requestLabel, deliveryLabel } from './i18n/receipts.ts'
import { tr } from './i18n/workspace.ts'
import { useState, useEffect } from 'react'
import {
  SquarePen,
  PanelLeft,
  Search,
  Settings2,
  Library,
  CalendarClock,
  Compass,
  Send,
  Archive,
  ArchiveRestore,
  Pin,
  PinOff,
  MoreHorizontal,
  ChevronDown,
  Blocks,
  GitBranch,
  FileClock,
} from 'lucide-react'
import { useDesk } from './context.ts'
import { Brand, IconButton, Menu, shortTime, statusName } from './ui.tsx'
import type { Task } from '../src/protocol/views.ts'
import { client, message } from './state/session.ts'

function Row({ task }: { task: Task }) {
  const { selected, nav, act, canEdit, home } = useDesk()
  const decision =
    task.status === 'waiting'
      ? home.activity?.rows.find((row) => row.taskId === task.id && row.requestId)
      : undefined
  const caption = deliveryLabel(task)
  const status = decision ? requestLabel(home, decision) : tr(statusName[task.status])
  return (
    <div className={'nav-row ' + (task.id === selected ? 'current' : '')}>
      <button
        className={caption ? 'nav-task has-receipt' : 'nav-task'}
        onClick={() => nav(task.id, task.agentId)}
        aria-current={task.id === selected ? 'page' : undefined}
        title={
          task.legacy
            ? task.title + ' · ' + task.legacy.source + ' / ' + task.legacy.remoteId
            : task.title
        }
      >
        {task.parent ? <GitBranch size={13} /> : task.legacy ? <FileClock size={13} /> : null}
        <span className="nav-text">
          <span className="ellipsis">{task.title}</span>
          {caption && (
            <small className="nav-caption ellipsis" title={caption}>
              {caption}
            </small>
          )}
        </span>
        {[
          'waiting',
          'running',
          'failed',
          'unconfirmed',
          'pending',
          'not_applied',
          'review',
          'partial',
        ].includes(task.status) ? (
          <i title={status} aria-label={status} className={'state-dot ' + task.status} />
        ) : (
          <time>
            {!task.updated && task.legacy
              ? '#' + task.legacy.remoteId.slice(-6)
              : shortTime(task.updated)}
          </time>
        )}
      </button>
      {canEdit && (
        <Menu
          className="icon-btn row-actions"
          label={tr('{0}的操作', task.title)}
          items={[
            {
              label: task.pinned ? tr('取消置顶') : tr('置顶'),
              icon: task.pinned ? <PinOff /> : <Pin />,
              action: () => act({ kind: 'task.update', taskId: task.id, pinned: !task.pinned }),
            },
            {
              label: tr('归档'),
              icon: <Archive />,
              disabled: !!task.active,
              action: () => act({ kind: 'task.update', taskId: task.id, archived: true }, tr('已归档')),
            },
          ]}
        >
          <MoreHorizontal />
        </Menu>
      )}
    </div>
  )
}
export function Sidebar({ toggle }: { toggle: () => void }) {
  const { home, agent, nav, modal, owner, online, toast } = useDesk()
  const [collapsed, setCollapsed] = useState(false)
  const scoped = home.history?.agentId === agent.id ? home.history : undefined
  const initial = scoped?.tasks ?? home.tasks.filter((t) => t.agentId === agent.id)
  const hasMore = scoped?.hasMore ?? home.hasMore
  const firstPage =
    agent.id + '/' + (hasMore ? 'more' : 'end') + '/' + initial.map((t) => t.id).join(',')
  const [expanded, expand] = useState({ page: firstPage, count: 0 })
  const [tail, setTail] = useState<{ page: string; tasks: Task[]; more: boolean }>()
  const [busy, setBusy] = useState(false)
  const wanted = firstPage === expanded.page && hasMore ? expanded.count : 0
  const extra = wanted && tail?.page === firstPage ? tail.tasks : []
  const more = wanted && tail?.page === firstPage ? tail.more : hasMore
  // Extra pages can change under a rename/archive from a different device.
  // Do not mix offsets across assistants, or append a stale reply after a switch.
  useEffect(() => {
    if (!wanted) {
      setBusy(false)
      return
    }
    const ac = new AbortController()
    const load = async () => {
      setBusy(true)
      const tasks: Task[] = []
      let more = true
      for (let i = 0; i < wanted && more; i++) {
        const page = await client.list('', false, initial.length + tasks.length, agent.id, ac.signal)
        if (ac.signal.aborted) return
        tasks.push(...page.tasks)
        more = page.hasMore
      }
      setTail({ page: firstPage, tasks, more })
    }
    void load()
      .catch((error) => {
        if (ac.signal.aborted) return
        toast(message(error))
        expand({ page: firstPage, count: 0 })
      })
      .finally(() => {
        if (!ac.signal.aborted) setBusy(false)
      })
    return () => ac.abort()
  }, [firstPage, wanted, agent.id, home.cursor, initial.length, toast])
  const next = () => expand({ page: firstPage, count: wanted + 1 })
  const tasks = [...new Map([...initial, ...extra].map((t) => [t.id, t])).values()]
  const pins = tasks.filter((t) => t.pinned)
  const recent = tasks.filter((t) => !t.pinned)
  const key =
    window.cogine?.platform === 'darwin' || (!window.cogine && /Mac/i.test(navigator.platform))
      ? '⌘'
      : 'Ctrl'
  return (
    <aside className="sidebar" aria-label={tr('工作导航')}>
      <header className="bar side-head">
        <button className="brand-btn" onClick={() => nav()}>
          <Brand />
        </button>
        <span className="push" />
        <IconButton label={tr('收起侧栏')} onClick={toggle}>
          <PanelLeft />
        </IconButton>
      </header>
      <nav className="nav-actions">
        <button aria-label={tr('新建任务')} className="new-task" onClick={() => nav()}>
          <SquarePen />
          {tr('新建任务')}
          <kbd>⇧ {key} O</kbd>
        </button>
        <button aria-label={tr('搜索任务')} onClick={() => modal('search')}>
          <Search />
          {tr('搜索任务')}
          <kbd>{key} K</kbd>
        </button>
        {owner && (
          <>
            <button onClick={() => modal('agents')}>
              <Compass />
              {tr('我的助手')}
            </button>
            <button onClick={() => modal('methods')}>
              <Library />
              {tr('方法库')}
            </button>
            <button onClick={() => modal('schedules')}>
              <CalendarClock />
              {tr('工作计划')}
            </button>
            {home.channels && (home.channels.configured || home.channels.routes.length > 0) && (
              <button onClick={() => modal('channels')}>
                <Send />
                {tr('渠道投递')}
                {home.channels.attention && <small className="danger">{tr('待核对')}</small>}
              </button>
            )}
          </>
        )}
      </nav>
      <div className="nav-history">
        {pins.length > 0 && (
          <>
            <h3>
              <Pin size={13} />
              {tr('置顶')}
            </h3>
            {pins.map((t) => (
              <Row key={t.id} task={t} />
            ))}
          </>
        )}
        <div className="nav-section">
          <button type="button" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed}>
            {tr('最近任务')}
            <ChevronDown size={13} style={{ transform: collapsed ? 'rotate(-90deg)' : undefined }} />
          </button>
          <IconButton label={tr('已归档')} onClick={() => modal('archive')}>
            <ArchiveRestore size={14} />
          </IconButton>
        </div>
        {!collapsed && (
          <>
            {recent.map((t) => (
              <Row key={t.id} task={t} />
            ))}
            {!recent.length && !more && (
              <p className="nav-empty">{pins.length ? tr('没有其他任务') : tr('新任务会显示在这里')}</p>
            )}
            {home.hasMore && !scoped && <p className="nav-empty">{tr('正在读取…')}</p>}
            {more && scoped && (
              <button className="nav-more" onClick={next} disabled={busy}>
                {busy ? tr('正在读取…') : tr('加载更多')}
              </button>
            )}
          </>
        )}
      </div>
      <footer className="nav-footer">
        {owner && (
          <button onClick={() => modal('extensions')}>
            <Blocks />
            {tr('扩展')}
          </button>
        )}
        <button aria-label={tr('设置')} onClick={() => modal('settings')}>
          <Settings2 />
          {tr('设置')}
          <span className="push" />
          <span title={home.name} className="host-label">
            <i className={'online-dot ' + (online ? '' : 'offline')} />
            {online ? (owner ? tr('本机') : tr('已连接')) : tr('已离线')}
          </span>
        </button>
      </footer>
    </aside>
  )
}
