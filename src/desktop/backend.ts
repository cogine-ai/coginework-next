import { tr } from './messages.ts'
import { fork, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '../protocol/client.ts'
import { loadEndpoint } from '../host/endpoint.ts'

export type Backend = { url: string; owned: boolean; close: () => Promise<void> }
type BootMessage = { type: 'ready'; url: string } | { type: 'failure'; message: string; code?: string }

async function existing(root: string) {
  try {
    const endpoint = loadEndpoint(root)
    const info = await new Client(endpoint.url, endpoint.secret).home(AbortSignal.timeout(1800))
    if (info.protocol === 1 && info.access === 'owner') return endpoint.url
  } catch {}
}

function requestStop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const force = setTimeout(() => child.kill('SIGKILL'), 8000)
    child.once('exit', () => {
      clearTimeout(force)
      resolve()
    })
    if (child.connected) child.send('close', () => {})
    else child.kill()
  })
}
async function launch(root: string, port: number, onLoss: () => void): Promise<Backend> {
  const child = fork(
    new URL('../host/main.js', import.meta.url),
    ['serve', '--home', root, '--port', String(port)],
    {
      cwd: root,
      execArgv: [],
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CW_DESKTOP_HOST: '1' },
    },
  )
  let stopping: Promise<void> | undefined
  const close = () => (stopping ??= requestStop(child))
  let ready = false
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error(tr('等待工作主机超时'))), 35_000)
      child.once('error', (err) => {
        clearTimeout(timeout)
        reject(err)
      })
      child.once('exit', () => {
        clearTimeout(timeout)
        if (!ready) reject(Error(tr('工作主机已退出')))
        else if (!stopping) onLoss()
      })
      child.once('message', (event: BootMessage) => {
        clearTimeout(timeout)
        if (event.type === 'failure') {
          reject(Object.assign(Error(event.message), { code: event.code }))
        } else if (event.type === 'ready' && /^http:\/\/127\.0\.0\.1:\d+$/.test(event.url)) {
          ready = true
          resolve(event.url)
        } else reject(Error(tr('工作主机响应无效')))
      })
    })
    return { url, owned: true, close }
  } catch (error) {
    await close()
    throw error
  }
}
export async function backend(root: string, onLoss: () => void): Promise<Backend> {
  const url = await existing(root)
  if (url) return { url, owned: false, close: async () => {} }
  // Reuse the prior origin so a browser can find this space's drafts after restart.
  const last = join(root, 'desktop-port')
  let port = 4747
  try {
    const saved = Number(readFileSync(last, 'utf8'))
    if (Number.isInteger(saved) && saved >= 1024 && saved < 65536) port = saved
  } catch {}
  const fixed = process.env.CW_PORT !== undefined
  if (fixed) port = Number(process.env.CW_PORT)
  let host: Backend
  try {
    host = await launch(root, port, onLoss)
  } catch (err) {
    if (fixed || (err as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw err
    host = await launch(root, 0, onLoss)
  }
  if (!fixed) {
    try {
      writeFileSync(last, new URL(host.url).port, { mode: 0o600 })
    } catch {}
  }
  return host
}
