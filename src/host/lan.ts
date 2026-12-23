import { networkInterfaces } from 'node:os'
import type { Network } from '../protocol/connect.ts'
import type { Connect } from './connect.ts'
import { check, WorkError } from './errors.ts'

export function nearby(): Network[] {
  const found = new Map<string, Network>()
  for (const [name, rows] of Object.entries(networkInterfaces())) {
    for (const { internal, family, address } of rows ?? []) {
      if (internal || family !== 'IPv4') continue
      const [a, b] = address.split('.').map(Number)
      if (
        a === 10 ||
        (a === 192 && b === 168) ||
        (a === 172 && b! >= 16 && b! <= 31) ||
        (a === 100 && b! >= 64 && b! <= 127)
      )
        found.set(address, { name, address })
    }
  }
  return [...found.values()].sort(
    (a, b) => Number(!/^en|^wl|^eth/i.test(a.name)) - Number(!/^en|^wl|^eth/i.test(b.name)),
  )
}
type Connection = { address: string; close: () => Promise<void> }
/** A deliberate, process-scoped listener. Only the OS-provided list can supply a bind address. */
export function directAccess(
  connect: Connect,
  open: (address: string) => Promise<Connection>,
  choices = nearby,
) {
  let current: Connection | undefined
  let closed = false
  let tail = Promise.resolve()
  async function change(ip: string | null) {
    check(!closed, 'closing', '工作主机正在关闭')
    if (!ip) {
      if (!current) return
      connect.manage({ kind: 'pause', paused: true })
      connect.address = undefined
      await current.close()
      current = undefined
      return
    }
    if (current) {
      check(new URL(current.address).hostname === ip, 'in_use', '请先关闭原有的局域网入口')
      return
    }
    check(
      choices().some((x) => x.address === ip),
      'not_local',
      '本机网络已变化，请重新选择',
    )
    try {
      current = await open(ip)
    } catch {
      throw new WorkError('lan_failed', '无法监听此网卡，请检查网络或选择其他地址')
    }
    connect.address = current.address
    connect.manage({ kind: 'pause', paused: false })
  }
  return {
    info: () => ({ temporary: !!current, networks: current ? [] : choices() }),
    select(ip: string | null) {
      const now = tail.then(() => change(ip))
      tail = now.catch(() => {})
      return now
    },
    async close() {
      closed = true
      await tail
      await current?.close()
    },
  }
}
