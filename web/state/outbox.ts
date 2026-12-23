import { tr } from '../i18n/workspace.ts'
import { useEffect, useRef, useState } from 'react'
import { RemoteError } from '../../src/protocol/client.ts'
import type { Receipt } from '../../src/protocol/commands.ts'
import type { drafts, Outgoing } from './drafts.ts'
import { client, message } from './session.ts'

type Props = {
  storage: ReturnType<typeof drafts>
  online: boolean
  notice: (text: string) => void
  accepted: (out: Outgoing, receipt: Receipt) => void
  restore: (out: Outgoing) => boolean
}

// Reopening a tab can check receipts, but cannot give a prompt permission to run.
// Only an explicit send or retry dispatches the original stable command.
export function useOutbox({ storage, online, notice, accepted, restore }: Props) {
  const [pending, setPending] = useState(storage.pending)
  const [sending, setSending] = useState<string>()
  const sendingNow = useRef('')
  const callbacks = useRef({ accepted, restore, notice })
  callbacks.current = { accepted, restore, notice }

  function settle(out: Outgoing, receipt: Receipt) {
    storage.settle(out.cmd.commandId)
    callbacks.current.accepted(out, receipt)
  }
  useEffect(() => {
    if (!online) return
    let active = true
    async function checkReceipts() {
      for (const out of storage.pending()) {
        if (!active) break
        if (sendingNow.current === out.cmd.commandId) continue
        try {
          const result = await client.reconcile(out.cmd)
          if (
            active &&
            result.state === 'accepted' &&
            !sendingNow.current &&
            storage.pending().some((p) => p.cmd.commandId === out.cmd.commandId)
          ) {
            settle(out, result.receipt)
            setPending(storage.pending())
          }
        } catch {
          /* Preserve the original for a manual retry or the next connection. */
        }
      }
    }
    void checkReceipts()
    const reconcile = () => {
      if (!document.hidden) void checkReceipts()
    }
    const changed = (event: StorageEvent) => {
      if (
        event.storageArea === localStorage &&
        event.newValue === null &&
        event.key?.includes('.pending.')
      )
        setPending(storage.pending())
    }
    window.addEventListener('storage', changed)
    document.addEventListener('visibilitychange', reconcile)
    return () => {
      active = false
      window.removeEventListener('storage', changed)
      document.removeEventListener('visibilitychange', reconcile)
    }
  }, [online, storage])

  async function deliver(out: Outgoing, edit = false) {
    const id = out.cmd.commandId
    if (sendingNow.current) return
    sendingNow.current = id
    setSending(id)
    setPending(storage.pending())
    notice('')
    try {
      if (edit) {
        const result = await client.reconcile(out.cmd, true)
        if (result.state === 'accepted') settle(out, result.receipt)
        else if (
          result.state === 'withdrawn' &&
          storage.pending().some((p) => p.cmd.commandId === id)
        ) {
          if (callbacks.current.restore(out)) storage.settle(id)
          else notice(tr('旧请求已撤回。请保留或发送当前内容，再恢复这条草稿。'))
        }
        return
      }
      const receipt = await client.dispatch(out.cmd)
      settle(out, receipt)
    } catch (error) {
      if (!edit && (!(error instanceof RemoteError) || error.status >= 500)) {
        const check = await client.reconcile(out.cmd).catch(() => null)
        if (check?.state === 'accepted') {
          settle(out, check.receipt)
          return
        }
      }
      notice(message(error))
    } finally {
      setPending(storage.pending())
      setSending(undefined)
      sendingNow.current = ''
    }
  }
  return { pending, sending, deliver }
}
