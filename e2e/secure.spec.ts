import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:https'
import { request as forward } from 'node:http'
import { test, expect, button, submit } from './fixtures.ts'
import { Client } from '../src/protocol/client.ts'
import { envelope } from '../src/protocol/envelope.ts'
import { resumeIdleMs } from '../src/protocol/activity.ts'
import type { startHost } from '../src/host/server.ts'

// A local-only proxy holds an event stream open without delivering bytes. Plain
// HTTP continues to work behind it. This catches "online" but permanently stale UIs.
async function gateway(cert: string, key: string) {
  let port = 0
  let streams = 0
  let silence = 0
  const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
    const id = req.url?.startsWith('/api/events') ? ++streams : 0
    const call = forward(
      {
        hostname: '127.0.0.1',
        port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: '127.0.0.1:' + port },
      },
      (upstream) => {
        res.writeHead(upstream.statusCode!, upstream.headers)
        res.flushHeaders()
        upstream.on('error', () => res.destroy())
        upstream.on('data', (chunk) => {
          if (!id || id !== silence) res.write(chunk)
        })
        upstream.on('end', () => res.end())
      },
    )
    call.on('error', () => res.destroy())
    res.once('close', () => call.destroy())
    req.pipe(call)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  return {
    origin: 'https://127.0.0.1:' + address.port,
    target: (n: number) => {
      port = n
    },
    silent: () => {
      silence = streams
      return streams
    },
    streams: () => streams,
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}

for (const direct of [true, false])
  test(
    'paired HTTPS ' +
      (direct ? 'direct' : 'via gateway') +
      ' persists across restart, reconnects after sleep and respects revocation',
    async ({ browser }) => {
      test.skip(
        spawnSync('openssl', ['version']).status !== 0,
        'Requires a local openssl for the ephemeral certificate',
      )
      const main: typeof import('../src/host/server.ts') = await import(
        new URL('../dist/host/server.js', import.meta.url).href
      )
      const dir = mkdtempSync(join(tmpdir(), 'cw-https-'))
      const cert = join(dir, 'test.cert'),
        key = join(dir, 'test.key')
      let proxy: Awaited<ReturnType<typeof gateway>> | undefined
      let host: Awaited<ReturnType<typeof startHost>> | undefined
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        ignoreHTTPSErrors: true,
      })
      try {
        execFileSync(
          'openssl',
          [
            'req',
            '-newkey',
            'rsa:2048',
            '-nodes',
            '-x509',
            '-days',
            '1',
            '-keyout',
            key,
            '-out',
            cert,
            '-subj',
            '/CN=127.0.0.1',
          ],
          { stdio: 'ignore' },
        )
        if (!direct) proxy = await gateway(cert, key)
        // Reserve a loopback port using the listener itself for direct access.
        const boot = (port = 0) =>
          main.startHost({
            root: join(dir, 'space'),
            port: 0,
            modelEnv: { CW_OFFLINE: '1' },
            remote: direct
              ? { address: 'https://127.0.0.1:0', port, cert, key }
              : { address: proxy!.origin, port },
          })
        if (!direct) {
          const net = await import('node:net')
          const reservation = net.createServer()
          await new Promise<void>((resolve) => reservation.listen(0, '127.0.0.1', resolve))
          const address = reservation.address()
          if (!address || typeof address === 'string') throw Error()
          const port = address.port
          await new Promise<void>((resolve) => reservation.close(() => resolve()))
          proxy!.target(port)
          host = await boot(port)
        } else host = await boot()
        const owner = new Client(host.url, host.secret)
        const invite = await owner.manage({ kind: 'invite', access: 'control' })
        if (!('url' in invite)) throw Error()
        const phone = await context.newPage()
        await phone.goto(invite.url)
        await button(phone, '申请连接').click()
        await expect(phone.locator('.verification')).toBeVisible()
        const [pending] = (await owner.connections()).devices
        expect(pending?.state).toBe('pending')
        await owner.manage({ kind: 'approve', access: 'control', deviceId: pending!.id })
        await expect(phone.getByLabel('工作要求')).toBeVisible()
        const [cookie] = await context.cookies()
        expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: 'Strict' })
        await submit(phone, '/提醒 开始检查')
        await expect(phone.locator('.answer')).toContainText('开始检查')
        const original = phone.url()
        await phone.getByLabel('工作要求').fill('锁屏之前的草稿')
        if (proxy) {
          await expect.poll(() => proxy!.streams()).toBeGreaterThan(0)
          const first = proxy.silent()
          const home = await owner.home()
          await owner.dispatch(
            envelope(home, {
              kind: 'task.send',
              taskId: home.tasks[0]!.id,
              text: '/提醒 休眠期间已完成',
            }),
          )
          await phone.clock.setFixedTime(new Date(Date.now() + resumeIdleMs + 1000))
          await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
          await expect.poll(() => proxy!.streams()).toBeGreaterThan(first)
          await expect(phone.locator('.answer').last()).toContainText('休眠期间已完成')
        } else {
          const port = Number(new URL(host.connectUrl!).port)
          await host.close()
          await expect(phone.getByText('主机连接中断', { exact: false })).toBeVisible()
          host = await boot(port)
          await phone.evaluate(() => window.dispatchEvent(new Event('online')))
          await expect(button(phone, '发送')).toBeEnabled()
          await expect(phone.locator('.answer')).toContainText('开始检查')
        }
        expect(phone.url()).toBe(original)
        await expect(phone.getByLabel('工作要求')).toHaveValue('锁屏之前的草稿')
        const admin = new Client(host.url, host.secret)
        await admin.manage({ kind: 'revoke', deviceId: pending!.id })
        await expect(phone.getByText(/原连接已撤销/)).toBeVisible()
        expect((await phone.request.get(host.connectUrl + '/api/home')).status()).toBe(401)
        expect((await admin.home()).tasks).toHaveLength(1)
      } finally {
        await context.close()
        proxy?.close()
        await host?.close()
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
