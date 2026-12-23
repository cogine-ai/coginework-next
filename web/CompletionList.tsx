import { tr } from './i18n/workspace.ts'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { BookMarked, FileText, FolderOpen, Layers3, Paperclip, Slash } from 'lucide-react'
import type { Directory } from '../src/protocol/client.ts'
import type { Draft } from './state/drafts.ts'
import { attachmentCount } from './state/paste.ts'
import { commands, completion, mentions, type Option, type Trigger } from './state/completions.ts'
import { useDesk } from './context.ts'
import { client, message } from './state/session.ts'

const icons = {
  command: Slash,
  method: BookMarked,
  skill: Layers3,
  folder: FolderOpen,
  resource: Paperclip,
  file: FileText,
}
type Props = {
  field: RefObject<HTMLTextAreaElement | null>
  current: RefObject<Draft>
  update: (patch: Partial<Draft>) => void
  notice: (text: string) => void
  browse: () => void
  disabled: boolean
}

function useFiles(trigger: Trigger | undefined, roots: string[]) {
  const [result, set] = useState<{ key: string; value: Directory }>()
  const key = trigger?.kind === 'mention' && roots.length ? JSON.stringify([roots, trigger.query]) : ''
  useEffect(() => {
    if (!key) return
    const [ids, q] = JSON.parse(key) as [string[], string]
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void client
        .findFiles(ids, q, controller.signal)
        .then((value) => set({ key, value }))
        .catch(() => {
          if (!controller.signal.aborted) set({ key, value: { files: [], more: true } })
        })
    }, 100)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [key])
  return {
    pending: !!key && result?.key !== key,
    value: key === result?.key ? result.value : undefined,
  }
}
export function useCompletions({ field, current, update, notice, browse, disabled }: Props) {
  const { home, item, agent, owner } = useDesk()
  const [typed, show] = useState<Trigger>()
  const [index, select] = useState(0)
  const [loading, mark] = useState(false)
  const navigation = useRef(false)
  const caret = useRef<{ text: string; offset: number } | undefined>(undefined)
  const draft = current.current
  // Position the caret in the commit that inserts the completion. Waiting
  // until the next frame can overwrite a newer selection or steal focus.
  useLayoutEffect(() => {
    const next = caret.current
    if (!next) return
    caret.current = undefined
    const input = field.current
    if (!input || input.value !== next.text) return
    input.focus()
    input.setSelectionRange(next.offset, next.offset)
  }, [field, draft.text, typed])
  const trigger = !disabled && typed?.text === draft.text ? typed : undefined
  const { pending, value } = useFiles(trigger, owner ? (item?.task.roots ?? draft.roots) : [])
  const rows = !trigger
    ? []
    : trigger.kind === 'command'
      ? commands(trigger.query, home, agent.id)
      : mentions(trigger.query, home, item, draft, value)
  const active = Math.min(index, rows.length - 1)
  const visible = !!trigger && (!!rows.length || pending)
  const id = 'input-completions'
  function close() {
    show(undefined)
    select(0)
  }
  function change(el: HTMLTextAreaElement) {
    select(0)
    show(
      !disabled && el.selectionStart === el.selectionEnd
        ? completion(el.value, el.selectionStart)
        : undefined,
    )
  }
  useEffect(() => {
    if (visible && active >= 0)
      document.getElementById(id + '-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [active, visible])
  async function choose(option: Option) {
    if (!trigger || navigation.current || current.current !== draft) return
    if (!!(option.file || option.entry) && attachmentCount(draft) >= 24) {
      notice(tr('一条消息最多附加 24 个文件'))
      close()
      return
    }
    navigation.current = true
    mark(true)
    try {
      const file = option.entry
        ? await client.capture(option.entry.rootId, option.entry.path)
        : option.file
      if (!field.current || current.current !== draft) return
      const head =
        draft.text.slice(0, trigger.start) + (option.kind === 'command' ? option.name + ' ' : '')
      const text = head + draft.text.slice(trigger.end)
      if (option.kind !== 'folder') caret.current = { text, offset: head.length }
      update({ ...option.patch, text, ...(file ? { files: [...draft.files, file] } : {}) })
      close()
      if (option.kind === 'folder') return browse()
    } catch (e) {
      notice(message(e))
    } finally {
      mark(false)
      navigation.current = false
    }
  }
  function key(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !visible ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.shiftKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey
    )
      return false
    const name = event.key
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(name)) {
      close()
      return false
    }
    if (name === 'Escape') close()
    else if ((name === 'ArrowUp' || name === 'ArrowDown') && rows.length)
      select((active + rows.length + (name === 'ArrowDown' ? 1 : -1)) % rows.length)
    else if (name === 'Enter' || name === 'Tab') {
      if (!loading && rows[active] && !(pending && rows[active].kind === 'folder'))
        void choose(rows[active])
      else if (name === 'Tab') {
        close()
        return false
      }
    } else return false
    event.preventDefault()
    event.stopPropagation()
    return true
  }
  return {
    key,
    close,
    change,
    loading,
    input: {
      'aria-autocomplete': 'list' as const,
      'aria-controls': visible ? id : undefined,
      'aria-activedescendant': visible && active >= 0 ? id + '-' + active : undefined,
      onBlur: close,
      onPointerDown: close,
    },
    menu: visible && (
      <div className="completion-menu">
        <div className="completion-head">
          <span>{trigger?.kind === 'command' ? tr('指令与方法') : tr('引用文件')}</span>
          <span>
            {loading ? tr('正在读取文件…') : pending ? tr('正在查找…') : tr('↑ ↓ 选择 · Esc 关闭')}
          </span>
        </div>
        <div
          id={id}
          role="listbox"
          aria-label={trigger?.kind === 'command' ? tr('指令与方法') : tr('引用文件')}
        >
          {rows.map((row, i) => {
            const Icon = icons[row.kind]
            return (
              <button
                key={row.kind + row.id}
                id={id + '-' + i}
                type="button"
                tabIndex={-1}
                role="option"
                aria-selected={active === i}
                disabled={loading}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void choose(row)}
              >
                <Icon />
                <span className="ellipsis">
                  <b>{row.name}</b>
                  <small className="ellipsis">{row.detail}</small>
                </span>
              </button>
            )
          })}
        </div>
      </div>
    ),
  }
}
