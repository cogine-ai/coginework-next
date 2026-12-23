import { execFileSync } from 'node:child_process'
import { randomBytes, X509Certificate } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join, resolve } from 'node:path'
import { z } from '../protocol/schema.ts'
import { check } from './errors.ts'
import type { RemoteOptions } from './server.ts'

const port = z.number().int().min(1).max(65535)
const manifest = z.strictObject({
  version: z.literal(1),
  origin: z.string(),
  localPort: port,
  relayPort: port,
})
type Site = z.infer<typeof manifest>

// One HTTPS origin per personal relay. The public URL and the publisher may use
// different ports. Neither port identifies a CogineWork workspace or a device.
function address(site: Site) {
  const url = new URL(site.origin)
  check(
    url.protocol === 'https:' &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      !url.username &&
      !url.password &&
      /^[a-z0-9.-]+$/i.test(url.hostname) &&
      (!url.port || Number(url.port) > 0),
    'relay_url',
    '请提供 HTTPS 网站根地址和域名或 IPv4 地址',
  )
  check(site.relayPort !== Number(url.port || 443), 'relay_port', '站点与发布端口须不同')
  return url
}

export function relayOptions(dir: string, cert?: string, key?: string): RemoteOptions {
  const site = manifest.parse(JSON.parse(readFileSync(join(dir, 'connect.json'), 'utf8')))
  const url = address(site)
  check(cert && key, 'relay_tls', '请用 --cert 和 --key 指定站点证书链和私钥')
  const leaf = new X509Certificate(readFileSync(cert))
  check(
    isIP(url.hostname) ? leaf.checkIP(url.hostname) : leaf.checkHost(url.hostname),
    'relay_cert',
    '站点证书与连接地址不匹配',
  )
  check(
    Date.parse(leaf.validFrom) <= Date.now() && Date.now() < Date.parse(leaf.validTo),
    'relay_cert',
    '站点证书尚未生效或已经到期',
  )
  return { address: url.origin, relay: true, listen: '127.0.0.1', port: site.localPort, cert, key }
}

const shared = `log.to = "console"
log.level = "warn"
log.disablePrintColor = true
auth.method = "token"
auth.tokenSource.type = "file"
auth.tokenSource.file.path = "./private/credential"
auth.additionalScopes = ["HeartBeats", "NewWorkConns"]
transport.tls.trustedCaFile = "./private/pair-ca.pem"`

function publisher(site: Site) {
  return `serverAddr = ${JSON.stringify(address(site).hostname)}
serverPort = ${site.relayPort}
loginFailExit = false
${shared}
transport.tls.enable = true
transport.tls.serverName = "relay.connect.invalid"
transport.tls.certFile = "./private/publisher.pem"
transport.tls.keyFile = "./private/publisher.key"

[[proxies]]
name = "work-https"
type = "tcp"
localIP = "127.0.0.1"
localPort = ${site.localPort}
remotePort = 8443
`
}

const relay = `bindAddr = "0.0.0.0"
bindPort = 7443
proxyBindAddr = "0.0.0.0"
allowPorts = [{ single = 8443 }]
maxPortsPerClient = 1
detailedErrorsToClient = false
${shared}
transport.tls.force = true
transport.tls.certFile = "./private/relay.pem"
transport.tls.keyFile = "./private/relay.key"
`

function compose(site: Site) {
  return `services:
  relay:
    build:
      context: ./image
      network: none
    working_dir: /site
    user: "\${CW_RELAY_UID:?set CW_RELAY_UID}:\${CW_RELAY_GID:?set CW_RELAY_GID}"
    restart: unless-stopped
    read_only: true
    cap_drop: [ALL]
    security_opt: [no-new-privileges:true]
    pids_limit: 128
    volumes:
      - "./frps.toml:/site/frps.toml:ro"
      - "./private:/site/private:ro"
    ports:
      - "${address(site).port || 443}:8443/tcp"
      - "${site.relayPort}:7443/tcp"
`
}

function put(path: string, content: string) {
  writeFileSync(path, content, { mode: 0o600, flag: 'wx' })
}
function issue(root: string) {
  const temp = join(root, 'ca')
  mkdirSync(temp, { mode: 0o700 })
  const openssl = (...args: string[]) =>
    execFileSync('openssl', args, { cwd: temp, timeout: 30000, stdio: 'ignore' })
  put(
    join(temp, 'root.cnf'),
    `[req]
prompt=no
distinguished_name=dn
x509_extensions=ca
[dn]
CN=CogineWork private publisher pair
[ca]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
`,
  )
  openssl(
    'req',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-x509',
    '-days',
    '730',
    '-sha256',
    '-config',
    'root.cnf',
    '-out',
    'ca.pem',
    '-keyout',
    'ca.key',
  )
  const secret = randomBytes(32).toString('hex')
  for (const [side, name, usage] of [
    ['host', 'publisher', 'clientAuth'],
    ['relay', 'relay', 'serverAuth'],
  ] as const) {
    const dir = join(root, side, 'private')
    mkdirSync(dir, { mode: 0o700 })
    put(join(dir, 'credential'), secret)
    copyFileSync(join(temp, 'ca.pem'), join(dir, 'pair-ca.pem'))
    const host = name + '.connect.invalid'
    put(
      join(temp, name + '.cnf'),
      `basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=${usage}
subjectAltName=DNS:${host}
`,
    )
    const key = join(dir, name + '.key')
    openssl(
      'req',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-sha256',
      '-subj',
      '/CN=' + host,
      '-out',
      name + '.csr',
      '-keyout',
      key,
    )
    chmodSync(key, 0o600)
    openssl(
      'x509',
      '-req',
      '-sha256',
      '-days',
      '365',
      '-in',
      name + '.csr',
      '-CA',
      'ca.pem',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-extfile',
      name + '.cnf',
      '-out',
      join(dir, name + '.pem'),
    )
  }
  rmSync(temp, { recursive: true })
}

// Local preparation only. Starts no listener, installs no service, transfers no files.
export function prepareRelay(origin: string, output: string, localPort = 4748, relayPort = 7443) {
  const site = manifest.parse({ version: 1, origin, localPort, relayPort })
  site.origin = address(site).origin
  const root = resolve(output),
    host = join(root, 'host'),
    edge = join(root, 'relay')
  mkdirSync(root, { mode: 0o700 })
  try {
    for (const dir of [host, edge]) {
      mkdirSync(dir, { mode: 0o700 })
      put(join(dir, '.gitignore'), '*\n')
    }
    put(join(root, '.gitignore'), '*\n')
    issue(root)
    put(join(host, 'connect.json'), JSON.stringify(site, null, 2) + '\n')
    put(join(host, 'frpc.toml'), publisher(site))
    put(join(edge, 'frps.toml'), relay)
    put(join(edge, 'compose.yaml'), compose(site))
    mkdirSync(join(edge, 'image'), { mode: 0o700 })
    put(
      join(edge, 'image', 'Dockerfile'),
      'FROM scratch\nCOPY --chmod=0555 frps /frps\nWORKDIR /site\nENTRYPOINT ["/frps","-c","frps.toml"]\n',
    )
    return { host, relay: edge, origin: site.origin }
  } catch (e) {
    rmSync(root, { recursive: true, force: true })
    throw e
  }
}
