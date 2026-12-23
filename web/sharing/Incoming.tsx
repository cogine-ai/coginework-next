import { assistantName } from '../i18n/labels.ts'
import { tr } from '../i18n/devices.ts'
import { type CommonMessage } from '../i18n/common.ts'
import { useEffect, useState } from 'react'
import { FilePlus, Share2 } from 'lucide-react'
import { useDesk } from '../context.ts'
import { Dialog, Spinner, sizeText } from '../ui.tsx'
import { client, message } from '../state/session.ts'
import { scope } from '../state/drafts.ts'
import { pendingShares, takeShare, type Shared } from './inbox.ts'
import type { Resource } from '../../src/protocol/views.ts'

const failures: Record<string, CommonMessage> = {
  incomplete: '文件内容不完整，本次分享未加入草稿。请回到原应用重新分享或从工作台选择文件。',
  empty: '没有可接收的内容。请先选择文字、网页或文件。',
  large: '每次最多分享 12 个文件、共 30 MB，文字限 6 万字。',
  full: '设备上的待接收内容已满，请先处理之前的分享。',
  inactive: '尚未连接可操作的工作台，配对后请重新分享。',
  error: '未能接收分享。请确认浏览器允许存储，或从工作台添加文件。',
}

function clearSignal() {
  history.replaceState(null, '', location.pathname + location.hash)
}
export function Incoming({ append }: { append: (item: Shared, resources: Resource[]) => void }) {
  const { home, item, agent, nav, session, toast } = useDesk()
  const key = scope(home)
  const [shares, set] = useState<Shared[]>([])
  const [active, choose] = useState(() => new URLSearchParams(location.search).get('incoming') ?? '')
  const [loaded, ready] = useState(false)
  const [busy, saving] = useState(false)
  const [error, warn] = useState('')
  const selected = shares.find((s) => s.id === active)
  useEffect(() => {
    let closed = false
    const scan = () =>
      pendingShares(key)
        .then((records) => {
          if (!closed) {
            set(records)
            ready(true)
          }
        })
        .catch(() => {
          if (!closed) ready(true)
        })
    void scan()
    window.addEventListener('focus', scan)
    return () => {
      closed = true
      window.removeEventListener('focus', scan)
    }
  }, [key])
  function hide() {
    clearSignal()
    choose('')
    warn('')
  }
  function move(id: string) {
    if (id === (item?.task.id ?? '')) return
    nav(id || undefined)
    history.replaceState(
      null,
      '',
      location.pathname + '?incoming=' + encodeURIComponent(active) + location.hash,
    )
  }
  async function finish(add: boolean) {
    if (!selected || busy) return
    saving(true)
    warn('')
    try {
      const refs: Resource[] = []
      if (add) {
        const available = await pendingShares(key)
        if (!available.some((s) => s.id === selected.id)) throw Error(tr('这份分享已处理或过期。'))
        for (const file of selected.files) {
          refs.push(await client.upload(file.name, new Uint8Array(file.data)))
        }
      }
      const taken = await takeShare(
        key,
        selected.id,
        add
          ? (s) => {
              const now = session.get()
              if (scope(now.home) !== key || now.selected !== item?.task.id || now.agentId !== agent.id)
                throw Error(tr('工作台已切换，请重新选择任务。'))
              append(s, refs)
            }
          : undefined,
      )
      if (!taken) throw Error(tr('这份分享已处理、过期或不属于当前工作台。'))
      set(shares.filter((s) => s.id !== selected.id))
      hide()
      if (add) toast(tr('已加入草稿，确认后再发送'))
    } catch (e) {
      warn(message(e))
    } finally {
      saving(false)
    }
  }
  if (!active)
    return shares.length ? (
      <button className="quiet pending-share" onClick={() => choose(shares[0]!.id)}>
        <Share2 />
        {tr('{0} 份分享待接收', shares.length)}
      </button>
    ) : null
  return (
    <Dialog
      title={tr('接收分享')}
      close={() => {
        if (!busy) hide()
      }}
    >
      <div className="dialog-body shared-material">
        {!loaded ? (
          <Spinner />
        ) : !selected ? (
          <>
            <p>
              {Object.hasOwn(failures, active)
                ? tr(failures[active]!)
                : tr('这份分享已处理、过期或不属于当前工作台。')}
            </p>
            <button className="secondary" onClick={hide}>
              {tr('知道了')}
            </button>
          </>
        ) : (
          <>
            <small>{tr('暂存在此设备上，48 小时内可接收。')}</small>
            {selected.text && <p className="plain">{selected.text}</p>}
            {selected.files.map((file, i) => (
              <div className="line" key={i}>
                <FilePlus />
                <span className="ellipsis">{file.name}</span>
                <small>{sizeText(file.size)}</small>
              </div>
            ))}
            <label className="field">
              {tr('添加到')}
              <select
                disabled={busy}
                value={item?.task.id ?? ''}
                onChange={(e) => move(e.target.value)}
              >
                <option value="">{tr('新任务 · {0}', assistantName(agent))}</option>
                {[
                  ...new Map(
                    [...(item ? [item.task] : []), ...home.tasks].map((t) => [t.id, t]),
                  ).values(),
                ]
                  .filter((t) => !t.archived && !t.legacy)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </select>
            </label>
            <small>
              {tr('只追加到所选草稿。确认后，附件会上传到「{0}」，不会自动发送给助手。', home.name)}
            </small>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <div className="line">
              <button className="quiet danger" disabled={busy} onClick={() => void finish(false)}>
                {tr('丢弃')}
              </button>
              <span className="push" />
              <button className="secondary" disabled={busy} onClick={hide}>
                {tr('稍后')}
              </button>
              <button className="primary" disabled={busy} onClick={() => void finish(true)}>
                {busy && <Spinner />}
                {tr('加入草稿')}
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
