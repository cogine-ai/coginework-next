import assert from 'node:assert/strict'
import { get } from 'node:http'
import { gunzipSync } from 'node:zlib'

// Inspect the bytes on the wire without a browser or fetch transparently decoding them.
function read(url, accept, method = 'GET') {
  const headers = accept === undefined ? {} : { 'accept-encoding': accept }
  return new Promise((resolve, reject) => {
    const request = get(url, { headers, method, signal: AbortSignal.timeout(8000) }, (res) => {
      const blocks = []
      res.on('error', reject)
      res.on('data', (chunk) => blocks.push(chunk))
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(blocks) }),
      )
    })
    request.on('error', reject)
  })
}

export async function checkStatic(url) {
  const doc = await read(url, 'gzip')
  assert.equal(doc.status, 200)
  assert.equal(doc.headers['content-encoding'], undefined)
  const html = doc.body.toString()
  assert.match(html, /CogineWork/)
  const paths = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:css|js))"/g)].map((m) => m[1])
  assert.ok(paths.some((p) => p.endsWith('.css')) && paths.some((p) => p.endsWith('.js')))
  const stats = { entries: paths.length, bytes: 0, transfer: 0 }
  for (const path of paths) {
    const target = new URL(path, url)
    const full = await read(target)
    const encoded = await read(target, 'gzip, deflate')
    const head = await read(target, 'GZIP', 'HEAD')
    const fallback = await read(target, 'gzip;q=0, *;q=0.8')
    for (const response of [encoded, full, head, fallback]) {
      assert.equal(response.status, 200)
      assert.match(response.headers['content-type'], path.endsWith('.js') ? /javascript/ : /text\/css/)
      assert.match(response.headers['cache-control'], /immutable/)
    }
    assert.equal(head.body.length, 0)
    assert.equal(Number(head.headers['content-length']), encoded.body.length)
    assert.equal(fallback.headers['content-encoding'], undefined)
    assert.ok(full.body.equals(fallback.body))
    if (encoded.headers['content-encoding'] === 'gzip') {
      assert.equal(head.headers['content-encoding'], 'gzip')
      assert.equal(encoded.headers.vary, 'Accept-Encoding')
      assert.ok(gunzipSync(encoded.body).equals(full.body))
    } else assert.ok(encoded.body.equals(full.body))
    stats.bytes += full.body.length
    stats.transfer += encoded.body.length
  }
  assert.ok(stats.transfer < stats.bytes)
  assert.equal((await read(new URL(paths[0], url), 'identity;q=0, *;q=0')).status, 406)
  assert.equal((await read(new URL(paths[0] + '.gz', url), 'gzip')).status, 404)
  return stats
}
