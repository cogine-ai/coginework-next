import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { unzipSync } from 'fflate'

// Only the disposable copy can drive the loopback fixture without a toolbar gesture.
export function unpackTestExtension(directory, archive) {
  const files = unzipSync(archive)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString())
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'storage'])
  assert.equal(manifest.host_permissions, undefined)
  assert.equal(manifest.default_locale, 'en')
  for (const code of ['en', 'zh_CN', 'zh_TW']) {
    const messages = JSON.parse(Buffer.from(files['_locales/' + code + '/messages.json']).toString())
    assert.ok(messages.extensionName.message)
  }
  manifest.host_permissions = ['http://127.0.0.1/*']
  files['manifest.json'] = Buffer.from(JSON.stringify(manifest))
  for (const [name, data] of Object.entries(files)) {
    assert.match(
      name,
      /^(?:[a-z]+\.(?:html|js|css|png|json)|LICENSE|NOTICE|_locales\/(?:en|zh_CN|zh_TW)\/messages\.json)$/,
    )
    const target = join(directory, name)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
  }
}
