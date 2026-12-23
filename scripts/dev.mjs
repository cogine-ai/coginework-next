import { build } from 'vite'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

// Keep development and production on the same HTTP routes and origin, including
// the cookie handshake, downloads and event stream. Reload after a UI rebuild.
const watcher = await build({ build: { watch: {}, reportCompressedSize: false } })
let server, stopping
function stop() {
  if (stopping) return
  stopping = true
  server?.kill('SIGTERM')
  void watcher.close()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
watcher.on('event', (event) => {
  if (event.code === 'ERROR') {
    console.error(event.error)
    return
  }
  if (event.code !== 'END' || stopping) return
  if (server) {
    console.log('工作台已构建，刷新窗口查看更新。')
    return
  }
  server = spawn(
    process.execPath,
    ['--watch', '--watch-preserve-output', 'src/host/main.ts', 'serve', ...process.argv.slice(2)],
    {
      stdio: 'inherit',
      env: { CW_HOME: resolve('.cw/dev'), CW_PORT: '4746', ...process.env },
    },
  )
  server.once('exit', (code) => {
    if (!stopping) process.exitCode = code ?? 1
    stop()
  })
})
