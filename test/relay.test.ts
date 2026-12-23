import { test } from 'node:test'
import assert from 'node:assert/strict'
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { prepareRelay, relayOptions } from '../src/host/relay.ts'
import { startHost } from '../src/host/server.ts'
import { Client } from '../src/protocol/client.ts'
import { temp } from './helpers.ts'

test('personal relay rejects ambiguous destinations and occupied output paths before provisioning', (t) => {
  const root = temp(t)
  const dir = join(root, 'new')
  for (const bad of [
    'http://work.test',
    'https://relay.invalid/prefix',
    'https://user@work.test',
    'https://work.test:7443',
    'https://work.test#code',
  ]) {
    assert.throws(() => prepareRelay(bad, dir))
    assert.ok(!existsSync(dir))
  }
  assert.throws(() => prepareRelay('https://work.test', root), /EEXIST/)
  assert.deepEqual(readdirSync(root), [])
})

test(
  'publisher and relay receive distinct identities, one exposure and no workspace secrets',
  { skip: spawnSync('openssl', ['version']).status !== 0 },
  (t) => {
    const root = temp(t)
    const dir = join(root, 'personal')
    const { host, relay, origin } = prepareRelay('https://work.example.org/', dir, 5002, 7445)
    assert.equal(origin, 'https://work.example.org')
    assert.deepEqual(readdirSync(dir).sort(), ['.gitignore', 'host', 'relay'])
    const secret = (side: string, file: string) => readFileSync(join(side, 'private', file), 'utf8')
    const token = secret(host, 'credential')
    assert.equal(token.length, 64)
    assert.equal(token, secret(relay, 'credential'))
    const a = new X509Certificate(secret(host, 'publisher.pem'))
    const b = new X509Certificate(secret(relay, 'relay.pem'))
    assert.equal(b.checkHost('relay.connect.invalid'), 'relay.connect.invalid')
    assert.notEqual(a.fingerprint256, b.fingerprint256)
    assert.notEqual(secret(host, 'publisher.key'), secret(relay, 'relay.key'))
    assert.equal(secret(host, 'pair-ca.pem'), secret(relay, 'pair-ca.pem'))
    assert.ok(!existsSync(join(relay, 'private', 'publisher.key')))
    assert.ok(!existsSync(join(host, 'private', 'relay.key')))
    if (process.platform !== 'win32')
      for (const side of [relay, host]) {
        assert.equal(statSync(side).mode & 0o777, 0o700)
        assert.equal(statSync(join(side, 'private', 'credential')).mode & 0o777, 0o600)
      }
    const client = readFileSync(join(host, 'frpc.toml'), 'utf8')
    const server = readFileSync(join(relay, 'frps.toml'), 'utf8')
    const compose = readFileSync(join(relay, 'compose.yaml'), 'utf8')
    assert.match(client, /localIP = "127\.0\.0\.1"\nlocalPort = 5002/)
    assert.match(client, /serverPort = 7445/)
    assert.match(server, /allowPorts = \[\{ single = 8443 \}\]/)
    assert.match(compose, /"443:8443\/tcp"/)
    assert.match(compose, /"7445:7443\/tcp"/)
    assert.ok(![client, server, compose].some((v) => v.includes(token) || v.includes('4747')))
    assert.throws(() => relayOptions(host), /证书/)
    assert.throws(
      () =>
        relayOptions(host, join(relay, 'private', 'relay.pem'), join(relay, 'private', 'relay.key')),
      /不匹配/,
    )
    assert.throws(() => prepareRelay(origin, dir), /EEXIST/)
    assert.equal(secret(host, 'credential'), token)
  },
)

test('a healthy endpoint belonging to another workspace fails the owner’s round-trip check without minting invitations', async (t) => {
  const launch = async (address: string) => {
    const host = await startHost({
      root: temp(t),
      port: 0,
      modelEnv: { CW_OFFLINE: '1' },
      remote: { address, port: 0 },
    })
    t.after(() => host.close())
    return { client: new Client(host.url, host.secret), url: host.connectUrl! }
  }
  const primary = await launch('http://127.0.0.1:0')
  const wrong = await launch(primary.url)
  const before = await primary.client.home()
  assert.equal((await primary.client.checkConnect()).ok, true)
  assert.equal((await wrong.client.checkConnect()).ok, false)
  assert.equal((await primary.client.home()).cursor, before.cursor)
  assert.deepEqual((await primary.client.connections()).devices, [])
  assert.deepEqual((await wrong.client.connections()).devices, [])
  assert.deepEqual(await new Client(primary.url).pairStatus(), { state: 'required' })
})
