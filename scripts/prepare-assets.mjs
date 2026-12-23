// Only public, content-hashed assets. Keep original files for static web hosting.
// A desktop bundle or server image needs only the smaller representation.
import { globSync } from 'node:fs'
import { readFile, writeFile, unlink } from 'node:fs/promises'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'
const compress = promisify(gzip)
const files = globSync('dist/web/assets/**/*.{js,mjs,css,wasm,svg,json}').values()
let raw = 0,
  packed = 0,
  count = 0
async function encode() {
  for (const path of files) {
    const bytes = await readFile(path)
    if (bytes.length < 512) continue
    const gz = await compress(bytes, { level: 6 })
    if (gz.length + 100 >= bytes.length) continue
    await writeFile(path + '.gz', gz)
    if (process.env.CW_COMPACT_WEB === '1') await unlink(path)
    count++
    raw += bytes.length
    packed += gz.length
  }
}
await Promise.all([encode(), encode(), encode()])
console.log('Static assets', { count, raw, packed })
