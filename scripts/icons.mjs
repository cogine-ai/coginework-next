import { createCanvas, loadImage } from '@napi-rs/canvas'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const svg = readFileSync('web/public/icon.svg', 'utf8')
const cache = new Map()
async function png(n) {
  if (cache.has(n)) return cache.get(n)
  const art = svg.replace('<svg ', `<svg width="${n}" height="${n}" `)
  const canvas = createCanvas(n, n)
  canvas.getContext('2d').drawImage(await loadImage(Buffer.from(art)), 0, 0, n, n)
  const bytes = canvas.toBuffer('image/png')
  cache.set(n, bytes)
  return bytes
}
for (const n of [180, 192, 512]) writeFileSync(`web/public/icon-${n}.png`, await png(n))

// Use the same vector artwork at native resolution in each shell.
mkdirSync('build/icons', { recursive: true })
const frames = []
for (const [tag, n] of Object.entries({
  icp4: 16,
  icp5: 32,
  icp6: 64,
  ic07: 128,
  ic08: 256,
  ic09: 512,
  ic10: 1024,
  ic11: 32,
  ic12: 64,
  ic13: 256,
  ic14: 512,
})) {
  const bytes = await png(n),
    head = Buffer.alloc(8)
  head.write(tag)
  head.writeUInt32BE(bytes.length + 8, 4)
  frames.push(head, bytes)
}
const icns = Buffer.concat([Buffer.alloc(8), ...frames])
icns.write('icns')
icns.writeUInt32BE(icns.length, 4)
writeFileSync('build/icons/cogine.icns', icns)
const sizes = [16, 24, 32, 48, 64, 128, 256]
const index = Buffer.alloc(6 + 16 * sizes.length)
index.writeUInt16LE(1, 2)
index.writeUInt16LE(sizes.length, 4)
let offset = index.length
const images = []
for (const [i, n] of sizes.entries()) {
  const bytes = await png(n),
    p = 6 + i * 16
  index[p] = index[p + 1] = n % 256
  index.writeUInt16LE(1, p + 4)
  index.writeUInt16LE(32, p + 6)
  index.writeUInt32LE(bytes.length, p + 8)
  index.writeUInt32LE(offset, p + 12)
  images.push(bytes)
  offset += bytes.length
}
writeFileSync('build/icons/cogine.ico', Buffer.concat([index, ...images]))
