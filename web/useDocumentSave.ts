import { tr } from './i18n/files.ts'
import { useRef, useEffect } from 'react'
import { envelope, type Action, type Command } from '../src/protocol/commands.ts'
import { RemoteError } from '../src/protocol/client.ts'
import type { Resource } from '../src/protocol/views.ts'
import { useDesk } from './context.ts'
import { client } from './state/session.ts'
export type DocumentSource = {
  file: Resource
  taskId: string
  readOnly: boolean
  base?: { artifactId: string; version: number }
}
async function confirm(cmd: Command) {
  // Atomically find the original receipt or disallow this lost request from
  // taking effect later. A subsequent edit always receives a fresh identity.
  const status = await client.reconcile(cmd, true)
  if (status.state === 'accepted') return status.receipt
  if (status.state === 'withdrawn')
    throw new RemoteError(409, 'withdrawn', tr('主机未收到上次保存，已保留改动，请重新保存。'))
  throw new Error(tr('保存结果暂时无法确认'))
}
export function useEditionCommand() {
  const { session } = useDesk()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const pending = useRef<Command | undefined>(undefined)
  return async (action: Action, commandId?: string, checkOnly = false) => {
    const cmd =
      !commandId && pending.current && JSON.stringify(pending.current.action) === JSON.stringify(action)
        ? pending.current
        : envelope(session.get().home, action, commandId)
    pending.current = cmd
    const receipt = checkOnly
      ? await confirm(cmd)
      : await client.dispatch(cmd).catch(async (e) => {
          if (e instanceof RemoteError && e.status < 500) throw e
          const status = await client.reconcile(cmd).catch(() => undefined)
          if (status?.state === 'accepted') return status.receipt
          throw e
        })
    if (pending.current === cmd) pending.current = undefined
    session.refresh()
    return { receipt, active: mounted.current && session.get().selected === receipt.taskId }
  }
}

export function useDocumentSave() {
  const { tool, toast } = useDesk()
  const dispatch = useEditionCommand()
  return async (action: Action) => {
    const { receipt, active } = await dispatch(action)
    if (!active) return
    tool({ type: 'artifact', id: receipt.entityId!, version: receipt.revision })
    toast(
      action.kind === 'office.export'
        ? tr('文件已生成')
        : (action.kind === 'office.save' || action.kind === 'pdf.fill') && action.base
          ? tr('新版本已保存')
          : tr('已另存副本'),
    )
  }
}
