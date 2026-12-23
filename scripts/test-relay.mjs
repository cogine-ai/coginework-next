/** Two private Docker networks. The relay is the only process that joins both.
 * Nothing publishes to the computer or the Internet. All identities are temporary. */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { copyFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'

const image = process.argv[2] ?? 'coginework-next:local'
assert.ok(process.argv[3], 'Pass the Docker image and a directory with Linux frpc and frps')
const bin = resolve(process.argv[3])
for (const tool of ['frpc', 'frps']) assert.ok(statSync(join(bin, tool)).isFile())
const id = 'cw-link-' + randomUUID().slice(0, 12)
const home = id + '-home',
  outside = id + '-client',
  site = 'work.test',
  origin = 'https://' + site + ':8443'
const installation = randomBytes(32).toString('hex')
const base = mkdtempSync(join(tmpdir(), 'cw-link-'))
const uid = process.getuid(),
  gid = process.getgid()
const user = uid + ':' + gid
const owned = []
const record = { origin, version: '0.72.1', networks: 2, publishedPorts: 0 }
function exec(args, input, env = process.env) {
  return execFileSync('docker', args, {
    input,
    env,
    encoding: 'utf8',
    timeout: 55000,
    maxBuffer: 2 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim()
}
const docker = (...args) => exec(args)
const bind = (path, target) => ['--mount', `type=bind,src=${path},dst=${target},readonly`]
function start(name, ...args) {
  const container = docker(
    'run',
    '--pull=never',
    '-d',
    '--name',
    id + '-' + name,
    '--init',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user',
    user,
    ...args,
  )
  owned.unshift(['rm', '-f', '-v', container])
  return container
}
async function until(check, label) {
  const limit = Date.now() + 45000
  do {
    if (check()) return
    await pause(250)
  } while (Date.now() < limit)
  throw Error('Timed out waiting for ' + label)
}
let work, forward, relay, phone
try {
  const { host, relay: edge } = JSON.parse(
    execFileSync(process.execPath, ['dist/host/main.js', 'prepare-relay', origin, join(base, 'site')], {
      encoding: 'utf8',
    }),
  )
  const cert = join(base, 'site.pem'),
    key = join(base, 'site.key')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-sha256',
      '-days',
      '1',
      '-nodes',
      '-subj',
      '/CN=' + site,
      '-addext',
      'subjectAltName=DNS:' + site,
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  copyFileSync(join(bin, 'frps'), join(edge, 'image/frps'))
  exec(
    ['compose', '--project-name', id, '-f', join(edge, 'compose.yaml'), 'config', '--quiet'],
    undefined,
    { ...process.env, CW_RELAY_UID: String(uid), CW_RELAY_GID: String(gid) },
  )
  docker('build', '--network', 'none', '--tag', id, join(edge, 'image'))
  owned.push(['image', 'rm', id])
  for (const name of [home, outside]) {
    docker('network', 'create', '--internal', name)
    owned.unshift(['network', 'rm', name])
  }
  work = start(
    'work',
    '--network',
    home,
    '--tmpfs',
    '/data:mode=1777',
    '-e',
    'CW_OFFLINE=1',
    '-e',
    'NODE_EXTRA_CA_CERTS=/site/site.pem',
    ...bind(cert, '/site/site.pem'),
    ...bind(key, '/site/site.key'),
    ...bind(join(host, 'connect.json'), '/site/connect.json'),
    image,
    'serve',
    '--relay',
    '/site',
    '--cert',
    '/site/site.pem',
    '--key',
    '/site/site.key',
  )
  const owner = (...args) => JSON.parse(docker('exec', work, 'node', 'dist/host/main.js', ...args))
  await until(() => {
    try {
      return owner('devices').address === origin
    } catch {
      return false
    }
  }, 'host')
  phone = start(
    'device',
    '--network',
    outside,
    '--read-only',
    '--entrypoint',
    'node',
    ...bind(resolve('scripts/relay-device.mjs'), '/app/scripts/relay-device.mjs'),
    ...bind(cert, '/client.pem'),
    '-e',
    'NODE_EXTRA_CA_CERTS=/client.pem',
    image,
    '-e',
    'setInterval(()=>{},30000)',
  )
  const check = (mode, args = {}) =>
    JSON.parse(
      exec(
        ['exec', '-i', phone, 'node', 'scripts/relay-device.mjs'],
        JSON.stringify({ mode, origin, installation, ...args }),
      ),
    )
  const address = docker(
    'inspect',
    '-f',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
    work,
  )
  assert.match(address, /^\d+\./)
  record.directBlocked = check('isolated', { address })
  console.log('Both networks are private. The client cannot call either host listener directly.')
  relay = start(
    'edge',
    '--network',
    home,
    '--network-alias',
    site,
    '--workdir',
    '/site',
    '--read-only',
    ...bind(join(edge, 'frps.toml'), '/site/frps.toml'),
    ...bind(join(edge, 'private'), '/site/private'),
    id,
  )
  docker('network', 'connect', '--alias', site, outside, relay)
  forward = start(
    'publisher',
    '--network',
    'container:' + work,
    '--read-only',
    '--entrypoint',
    '/frpc',
    '--workdir',
    '/site',
    ...bind(join(bin, 'frpc'), '/frpc'),
    ...bind(host, '/site'),
    image,
    '-c',
    'frpc.toml',
  )
  assert.equal(docker('exec', forward, '/frpc', '--version'), record.version)
  await until(() => check('ready'), 'published HTTPS endpoint')
  assert.equal(owner('devices').relay, true)
  record.sameHost = owner('check-connect').ok
  assert.equal(record.sameHost, true)
  const invitation = owner('invite')
  assert.ok(invitation.url.startsWith(origin + '/#pair='))
  const device = check('pair', { code: invitation.code })
  assert.equal(owner('devices').devices[0].check, device.check)
  owner('approve', device.id)
  const sent = check('send', { deviceId: device.id })
  record.approved = true
  record.events = true
  console.log('Paired through HTTPS; uploaded a file and observed the task over SSE.')
  docker('stop', '-t', '3', relay)
  record.offline = check('offline')
  const task = owner('wait', sent.receipt.taskId, '--timeout', '15')
  assert.ok(task.turns[0].verified)
  const before = performance.now()
  docker('start', relay)
  await until(() => check('ready'), 'republishing by the original client')
  record.reconnectMs = Math.round(performance.now() - before)
  const restored = check('resume', sent)
  record.turns = restored.turns
  record.net = restored.net
  console.log(
    'Restarted the relay, recovered the same receipt and verified one workbook with net 2350.',
  )
  owner('pause')
  record.paused = check('denied', restored)
  owner('resume')
  assert.deepEqual(check('resume', sent), restored)
  owner('revoke', device.id)
  record.revoked = check('denied', restored)
  assert.equal(owner('show', sent.receipt.taskId).turns.length, 1)
  const out = join(process.env.CW_EVIDENCE ?? 'artifacts', 'relay')
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'result.json'), JSON.stringify(record, null, 2) + '\n')
  console.log('Pause and revocation blocked subsequent reads. No public ports.', record)
} catch (e) {
  for (const box of [work, relay, forward].filter(Boolean)) {
    try {
      // Avoid echoing any credentials or data from inside the test.
      const log = docker('logs', '--tail', '12', box)
      console.error(log.replaceAll(/[a-z0-9_-]{24,}/gi, '…').slice(-850))
    } catch {}
  }
  throw e
} finally {
  for (const action of owned) {
    try {
      docker(...action)
    } catch {
      console.error('Cleanup failed for ' + action.at(-1))
      process.exitCode = 1
    }
  }
  rmSync(base, { recursive: true, force: true })
}
