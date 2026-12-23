import { language } from './i18n/language.ts'
import { assistantName } from './i18n/labels.ts'
import { tr } from './i18n/workspace.ts'
import { Deferred, prepareAnswers } from './Deferred.tsx'
import { lazy, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  ListTodo,
  PanelLeft,
  PanelRight,
  PanelRightClose,
  Smartphone,
  ChevronDown,
  MoreHorizontal,
  Plus,
  Archive,
  Flag,
  PenLine,
  BookMarked,
  SquarePen,
  GitFork,
  WifiOff,
  History,
} from 'lucide-react'
import { envelope, type Action } from '../src/protocol/envelope.ts'
import type { Artifact } from '../src/protocol/views.ts'
import { Workspace, type Desk, type WindowName, type Panel } from './context.ts'
import { taskNotifications } from './state/notifications.ts'
import { Session, client, message, useNarrow } from './state/session.ts'
import { IconButton, Avatar, Spinner, Menu } from './ui.tsx'
import { Sidebar } from './Sidebar.tsx'
import { WindowLink } from './WindowLink.tsx'
import { Composer } from './Composer.tsx'
import Dialogs from './Dialogs.tsx'
import { Timeline } from './Timeline.tsx'

const Inspector = lazy(() => import('./Inspector.tsx'))

export function App({ session }: { session: Session }) {
  const snap = useSyncExternalStore(session.subscribe, session.get)
  const { home, item, selected, online, loading } = snap
  const agent = home.agents.find((a) => a.id === snap.agentId) ?? home.agents[0]!
  const mobile = useNarrow()
  const compact = useNarrow('(max-width: 1079px)')
  const [mobileNav, setMobileNav] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('cw.sidebar') === 'closed')
  const [popup, open] = useState<WindowName>()
  const [modalTurn, source] = useState<string>()
  const modal = useCallback((name?: WindowName, turnId?: string) => {
    source(turnId)
    open(name)
  }, [])
  const [panel, tool] = useState<Panel>()
  const [info, toast] = useState('')
  // A transient toast was formatted at the time of the previous action.
  // Dismiss it on language change, without clearing persistent errors.
  const locale = language()
  useEffect(() => toast(''), [locale])
  const [draftNumber, setDraftNumber] = useState(0)
  const prev = useRef<string | undefined>(undefined)
  const [observe] = useState(taskNotifications)
  const [target, setTarget] = useState<string>()
  useEffect(() => {
    const desktop = window.cogine
    if (!desktop) return
    const changes = observe(home)
    if (localStorage.getItem('cw.notifications') !== '1') return
    for (const { title, body, taskId } of changes) desktop.notify(title, body, taskId)
  }, [home, observe])
  const showNav = mobile ? mobileNav : !collapsed && !(compact && panel)
  const owner = home.access === 'owner'
  const canEdit = home.access !== 'view'
  const nav = useCallback(
    (id?: string, agentId?: string, destination?: Panel) => {
      setTarget(undefined)
      if (!id) setDraftNumber((i) => i + 1)
      modal(undefined)
      prev.current = id
      tool(destination)
      setMobileNav(false)
      session.select(id, agentId)
    },
    [session, modal],
  )
  useEffect(
    () =>
      window.cogine?.onOpenTask?.((id) => {
        if (id === session.get().selected) return
        if (panel || document.querySelector('dialog[open],.queue-edit')) setTarget(id)
        else nav(id)
      }),
    [session, nav, panel],
  )
  const send = useCallback(
    async (action: Action) => {
      const receipt = await client.dispatch(envelope(session.get().home, action))
      session.refresh()
      return receipt
    },
    [session],
  )
  const act = useCallback(
    (a: Action, notice?: string) => {
      void send(a)
        .then(() => {
          if (notice) toast(notice)
        })
        .catch((e) => toast(message(e)))
    },
    [send],
  )
  const showArtifact = useCallback(
    (artifact: Artifact) => tool({ type: 'artifact', id: artifact.id, version: artifact.version }),
    [],
  )
  useEffect(session.start, [session])
  useEffect(() => {
    if (selected) prepareAnswers()
  }, [selected])
  useEffect(() => {
    const shortcuts = (e: KeyboardEvent) => {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        modal('search')
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        nav()
      }
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
        setMobileNav(false)
        tool(undefined)
      }
    }
    const off = window.cogine?.onNewTask(() => {
      if (!document.querySelector('dialog[open]')) nav()
    })
    document.addEventListener('keydown', shortcuts)
    return () => {
      document.removeEventListener('keydown', shortcuts)
      off?.()
    }
  }, [nav, modal])
  useEffect(() => {
    if (info) {
      const timer = setTimeout(() => toast(''), 4300)
      return () => clearTimeout(timer)
    }
  }, [info])
  useEffect(() => {
    document.title = item?.task.title ? item.task.title + ' · CogineWork' : 'CogineWork'
    if (prev.current !== selected) {
      prev.current = selected
      tool(undefined)
    }
  }, [selected, item?.task.title])
  useEffect(() => {
    if (!mobile) setMobileNav(false)
  }, [mobile])
  const desk: Desk = {
    ...snap,
    modalTurn,
    agent,
    owner,
    canEdit,
    mobile,
    nav,
    session,
    modal,
    tool,
    showArtifact,
    toast,
    send,
    act,
  }
  const toggle = () => {
    if (mobile) {
      setMobileNav((v) => !v)
      return
    }
    if (compact && panel) {
      tool(undefined)
      setCollapsed(false)
      return
    }
    localStorage.setItem('cw.sidebar', collapsed ? 'open' : 'closed')
    setCollapsed(!collapsed)
  }
  const task = item?.task
  const activity = home.activity
  const showActivity =
    !!activity?.total &&
    (activity.total > 1 || activity.rows[0]?.taskId !== selected || activity.needsInput > 0)
  const fork = () =>
    task &&
    void send({ kind: 'task.branch', mode: 'fork', taskId: task.id })
      .then((r) => nav(r.taskId))
      .catch((e) => toast(message(e)))
  return (
    <Workspace.Provider value={desk}>
      <div className={'shell ' + (showNav ? 'nav-shown ' : '') + (panel ? 'panel-shown' : '')}>
        {mobile && showNav && <button aria-label={tr('收起导航')} className="shade" onClick={toggle} />}
        {showNav && <Sidebar toggle={toggle} />}
        <main className="workarea" inert={mobile && !!(showNav || panel)}>
          <header className="bar">
            {!showNav && (
              <IconButton label={tr('展开导航')} onClick={toggle}>
                <PanelLeft />
              </IconButton>
            )}
            {task ? (
              <>
                <h1 className="task-title" title={task.title}>
                  {task.title}
                </h1>
                {!mobile && (
                  <span className="subagent">
                    <Avatar agent={agent} />
                    {assistantName(agent)}
                  </span>
                )}
              </>
            ) : (
              <Menu
                label={tr('选择助手')}
                className="agent-select"
                items={[
                  ...home.agents
                    .filter((a) => !a.archived)
                    .map((a) => ({
                      label: assistantName(a),
                      detail: a.legacy
                        ? [a.legacy.source, a.legacy.space, a.legacy.agent].join(' / ')
                        : undefined,
                      icon: <Avatar agent={a} />,
                      checked: a.id === agent.id,
                      action: () => nav(undefined, a.id),
                    })),
                  ...(owner
                    ? [{ label: tr('管理助手'), icon: <Plus />, action: () => modal('agents') }]
                    : []),
                ]}
              >
                <Avatar agent={agent} />
                {assistantName(agent)}
                <ChevronDown size={14} />
              </Menu>
            )}
            <div className="push" />
            {showActivity && activity && (
              <button
                className={'work-alert' + (activity.needsInput ? ' waiting' : '')}
                aria-label={tr('进行中的工作')}
                title={tr(
                  '{0} 项待处理 · {1} 项执行中',
                  activity.needsInput,
                  activity.total - activity.needsInput,
                )}
                onClick={() => modal('activity')}
              >
                <ListTodo />
                <span>{activity.needsInput || activity.total}</span>
                {!mobile && <span>{activity.needsInput ? tr('待处理') : tr('执行中')}</span>}
              </button>
            )}
            {task && canEdit && (
              <Menu
                label={tr('任务操作')}
                align="right"
                items={[
                  { label: tr('重命名'), icon: <PenLine />, action: () => modal('rename') },
                  ...(!task.legacy
                    ? [{ label: tr('任务目标'), icon: <Flag />, action: () => modal('goal') }]
                    : []),
                  { label: tr('独立分叉'), icon: <GitFork />, action: fork },
                  ...(owner
                    ? [
                        {
                          label: tr('保存为方法'),
                          icon: <BookMarked />,
                          action: () => modal('methodFromTask'),
                        },
                      ]
                    : []),
                  {
                    label: task.archived ? tr('恢复任务') : tr('归档任务'),
                    icon: task.archived ? <History /> : <Archive />,
                    action: () =>
                      act({ kind: 'task.update', taskId: task.id, archived: !task.archived }),
                  },
                ]}
              >
                <MoreHorizontal />
              </Menu>
            )}
            {!task && owner && (
              <button className="quiet connect-shortcut" onClick={() => modal('connect')}>
                <Smartphone />
                <span>{tr('连接设备')}</span>
              </button>
            )}
            {task && mobile && canEdit && (
              <IconButton label={tr('新建任务')} onClick={() => nav()}>
                <SquarePen />
              </IconButton>
            )}
            <IconButton
              label={panel ? tr('关闭资料栏') : tr('打开资料栏')}
              className={panel ? 'selected' : ''}
              onClick={() => tool(panel ? undefined : { type: 'files' })}
            >
              {panel ? <PanelRightClose /> : <PanelRight />}
            </IconButton>
          </header>
          {owner && <WindowLink />}
          {target && (
            <div className="alert" role="status">
              {tr('收到其他任务的通知')}
              <button onClick={() => nav(target)}>{tr('打开通知中的任务')}</button>
              <button onClick={() => setTarget(undefined)}>{tr('忽略')}</button>
            </div>
          )}
          {!online && (
            <div className="alert" role="status">
              <WifiOff />
              {tr('主机连接中断，草稿仍保留在本机。')}
              <button onClick={session.refresh}>{tr('重连')}</button>
            </div>
          )}
          {selected && !item ? (
            <div className="center">
              {loading ? <Spinner /> : <span>{snap.error ?? tr('正在连接…')}</span>}
            </div>
          ) : (
            <>
              {item && <Timeline key={'history:' + item.task.id} />}
              {!task && !canEdit ? (
                <section className="browse-home">
                  <h2>{tr('最近任务')}</h2>
                  {home.tasks.length ? (
                    home.tasks.map((t) => (
                      <button key={t.id} className="pick-row" onClick={() => nav(t.id, t.agentId)}>
                        <History />
                        <span>{t.title}</span>
                      </button>
                    ))
                  ) : (
                    <p className="muted">{tr('暂时没有可查看的任务。')}</p>
                  )}
                </section>
              ) : null}
              {task?.parent?.mode === 'delegate' ? (
                <div className="resume-import">
                  <span>{tr('只读查证')}</span>
                  <button className="secondary" onClick={() => nav(task.parent!.id)}>
                    {tr('返回主任务')}
                  </button>
                </div>
              ) : task?.legacy && canEdit ? (
                <div className="resume-import">
                  <button className="primary" onClick={fork}>
                    <GitFork />
                    {tr('用可见的已完成对话继续')}
                  </button>
                </div>
              ) : canEdit && !task?.archived ? (
                <Composer
                  sourcesOpen={popup === 'sources'}
                  key={selected ? 'write:' + selected : 'new:' + agent.id + '-' + draftNumber}
                />
              ) : (
                <div className="read-only">
                  {task?.archived ? tr('已归档，恢复后可以继续。') : tr('此设备具有查看权限。')}
                </div>
              )}
            </>
          )}
        </main>
        {panel && (
          <Deferred
            key={
              panel.type === 'files'
                ? 'files'
                : panel.type === 'resource'
                  ? panel.resource.id
                  : panel.id
            }
            close={() => tool(undefined)}
            pending={
              <div className="center">
                <Spinner />
              </div>
            }
          >
            <Inspector panel={panel} />
          </Deferred>
        )}
        {popup && popup !== 'sources' && (
          <Deferred key={popup} close={() => modal()}>
            <Dialogs name={popup} />
          </Deferred>
        )}
        {info && (
          <div className="toast" role="status" onClick={() => toast('')}>
            {info}
          </div>
        )}
      </div>
    </Workspace.Provider>
  )
}
