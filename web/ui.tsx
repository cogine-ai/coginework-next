import { tr } from './i18n/workspace.ts'
import { language } from './i18n/language.ts'
import { type CommonMessage } from './i18n/common.ts'
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  X,
  ChevronDown,
  Clapperboard,
  FileText,
  FileSpreadsheet,
  Image as Photo,
  File,
  Check,
  LoaderCircle,
} from 'lucide-react'
import type { Agent, Resource, Task } from '../src/protocol/views.ts'

export function Mark({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 112 112" fill="none" aria-hidden="true" className={'mark ' + className}>
      <g strokeWidth="9" strokeLinecap="round">
        <path d="M18 75A42 42 0 0 1 41 17" stroke="currentColor" />
        <path d="M71 17A42 42 0 0 1 98 59" stroke="#E27B54" />
        <path d="M85 86A42 42 0 0 1 29 88" stroke="#B2B7BC" />
        <circle cx="56" cy="56" r="15" stroke="currentColor" />
      </g>
      <circle cx="56" cy="14" r="10.5" fill="#DE734C" />
      <circle cx="95" cy="73" r="10.5" fill="#CF5736" />
      <circle cx="19" cy="75" r="10.5" fill="#939BA6" />
    </svg>
  )
}
export function Brand() {
  return (
    <span className="brand">
      <Mark />
      <span>
        Cogine<span className="brand-work">Work</span>
      </span>
    </span>
  )
}
export function Avatar({ agent }: { agent?: Agent }) {
  return (
    <span className={'avatar ' + (agent?.color ?? 'iris')} aria-hidden="true">
      {agent?.id !== 'default' ? (
        agent?.name.slice(0, 1)
      ) : (
        <svg viewBox="0 0 32 32" fill="none">
          <path
            d="M7 13c.5-4.4 4.4-6.5 9-6.5s8.5 2.1 9 6.5l.6 5a6.2 6.2 0 0 1-6 7H12a6.2 6.2 0 0 1-6-7Z"
            fill="currentColor"
          />
          <path
            d="M12 15v2.5M20 15v2.5"
            stroke="var(--avatar-bg)"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path d="M16 7V4.5l3-1" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      )}
    </span>
  )
}
export function IconButton({
  label,
  children,
  className = '',
  ...props
}: ComponentProps<'button'> & { label: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={'icon-btn ' + className}
      {...props}
    >
      {children}
    </button>
  )
}
export function Spinner() {
  return <LoaderCircle className="spin" aria-label={tr('正在处理')} size={17} />
}
export const statusName: Record<Task['status'], CommonMessage> = {
  idle: '未开始',
  running: '进行中',
  waiting: '等待处理',
  failed: '未完成',
  stopped: '已停止',
  done: '已完成',
  unconfirmed: '外部操作待核对',
  pending: '外部服务排队中',
  not_applied: '有外部操作未执行',
  partial: '部分完成',
  review: '目标待你确认',
}
export function sizeText(n: number) {
  return n < 1024
    ? n + ' B'
    : n < 1048576
      ? (n / 1024).toFixed(1) + ' KB'
      : (n / 1048576).toFixed(1) + ' MB'
}
export function shortTime(n: number) {
  if (!n) return tr('时间未知')
  const date = new Date(n)
  return new Intl.DateTimeFormat(
    language(),
    date.toDateString() === new Date().toDateString()
      ? { hour: '2-digit', minute: '2-digit', hour12: false }
      : { month: 'short', day: 'numeric' },
  ).format(date)
}
export function FileIcon({ file }: { file: Pick<Resource, 'name'> }) {
  const spreadsheet = /\.(xlsx|csv|tsv)$/i.test(file.name),
    picture = /\.(gif|jpg|png|webp|jpeg|cw\.json)$/i.test(file.name)
  const Icon = spreadsheet
    ? FileSpreadsheet
    : /\.(mov|mp4|webm|cwcut\.(json|zip))$/i.test(file.name)
      ? Clapperboard
      : picture
        ? Photo
        : /\.(md|txt|pdf|docx)$/i.test(file.name)
          ? FileText
          : File
  return (
    <span className={'file-icon ' + (spreadsheet ? 'excel' : picture ? 'art' : '')}>
      <Icon size={19} />
    </span>
  )
}
export function Dialog({
  title,
  children,
  close,
  wide = false,
}: {
  title: string
  children: ReactNode
  close: () => void
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className={wide ? 'wide' : ''}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="dialog-inner">
        <div className="dialog-title">
          <h2>{title}</h2>
          <IconButton label={tr('关闭')} onClick={close}>
            <X />
          </IconButton>
        </div>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}
type Option = {
  label: string
  icon?: ReactNode
  action: () => void
  disabled?: boolean
  danger?: boolean
  checked?: boolean
  detail?: string
}
export function Menu({
  label,
  items,
  children,
  className = '',
  side = 'bottom',
  align = 'left',
}: {
  label: string
  items: Option[]
  children: ReactNode
  className?: string
  side?: 'top' | 'bottom'
  align?: 'left' | 'right'
}) {
  const [position, setPosition] = useState<{ left: number; top?: number; bottom?: number }>()
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!position) return
    const close = (e: Event) => {
      if (!button.current?.contains(e.target as Node) && !menu.current?.contains(e.target as Node))
        setPosition(undefined)
    }
    const keys = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setPosition(undefined)
        button.current?.focus()
      }
      const list = Array.from(
        menu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [],
      )
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.length) {
        e.preventDefault()
        list[
          (list.indexOf(document.activeElement as HTMLButtonElement) +
            (e.key === 'ArrowDown' ? 1 : -1) +
            list.length) %
            list.length
        ]?.focus()
      }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', keys, true)
    window.addEventListener('resize', close)
    document.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', keys, true)
      window.removeEventListener('resize', close)
      document.removeEventListener('scroll', close, true)
    }
  }, [position])
  return (
    <>
      <button
        ref={button}
        aria-label={label}
        title={label}
        type="button"
        className={className || 'icon-btn'}
        aria-haspopup="menu"
        aria-expanded={!!position}
        onClick={(event) => {
          event.stopPropagation()
          if (position) {
            setPosition(undefined)
            return
          }
          const b = event.currentTarget.getBoundingClientRect()
          const up =
            side === 'top'
              ? b.top > 180
              : innerHeight - b.bottom < Math.min(items.length * 42, 300) &&
                b.top > innerHeight - b.bottom
          setPosition({
            left: Math.max(8, Math.min(innerWidth - 248, align === 'left' ? b.left : b.right - 240)),
            ...(up ? { bottom: innerHeight - b.top + 6 } : { top: b.bottom + 6 }),
          })
        }}
      >
        {children}
      </button>
      {position &&
        createPortal(
          <div
            role="menu"
            ref={menu}
            className="menu"
            style={{
              ...position,
              maxHeight: Math.min(380, innerHeight - (position.top ?? position.bottom ?? 0) - 12),
            }}
          >
            {items.map((option, i) => (
              <button
                type="button"
                role="menuitem"
                className={option.danger ? 'danger' : ''}
                disabled={option.disabled}
                key={i}
                onClick={(event) => {
                  event.stopPropagation()
                  setPosition(undefined)
                  option.action()
                }}
              >
                {option.icon}
                <span className="menu-text">
                  {option.label}
                  {option.detail && <small>{option.detail}</small>}
                </span>
                {option.checked && <Check className="accent" />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  )
}
export function SelectLine({
  value,
  onChange,
  label,
  children,
  options,
}: {
  value: string
  onChange: (s: string) => void
  label: string
  children: ReactNode
  options: { value: string; label: string }[]
}) {
  return (
    <label className="select-line" title={label}>
      {children}
      <ChevronDown size={14} />
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}
