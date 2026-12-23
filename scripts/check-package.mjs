// Run against a built checkout, including an independently rebuilt archive.
// This is a packaging check. It does not claim to have run a foreign executable.
import { openSync, readSync, closeSync, readFileSync, statSync, globSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve, relative, sep } from 'node:path'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { attributionFiles, packageContents } from './package-contents.mjs'

function checkBinary(path, platform, arch) {
  const fd = openSync(path, 'r')
  const bytes = Buffer.alloc(4096)
  try {
    assert.ok(readSync(fd, bytes) > 100)
  } finally {
    closeSync(fd)
  }
  if (platform === 'linux') {
    assert.deepEqual([...bytes.subarray(0, 6)], [127, 69, 76, 70, 2, 1])
    assert.equal(bytes.readUInt16LE(18), arch === 'x64' ? 62 : 183, path)
  } else if (platform === 'darwin') {
    assert.equal(bytes.readUInt32LE(0), 0xfeedfacf)
    assert.equal(bytes.readUInt32LE(4), arch === 'x64' ? 0x01000007 : 0x0100000c, path)
  } else {
    assert.equal(bytes.readUInt16LE(0), 0x5a4d)
    const pe = bytes.readUInt32LE(0x3c)
    assert.equal(bytes.readUInt32LE(pe), 0x4550)
    assert.equal(bytes.readUInt16LE(pe + 4), arch === 'x64' ? 0x8664 : 0xaa64, path)
    assert.equal(bytes.readUInt16LE(pe + 24), 0x20b)
  }
}

const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
export function checkPackage(target, platform, arch, build = process.cwd()) {
  assert.ok(['darwin', 'win32', 'linux'].includes(platform) && ['x64', 'arm64'].includes(arch))
  const mac = platform === 'darwin',
    windows = platform === 'win32'
  const bundle = join(target, 'CogineWork Next.app')
  const resources = mac ? join(bundle, 'Contents/Resources') : join(target, 'resources')
  const app = join(resources, 'app')
  const command = mac
    ? join(bundle, 'Contents/MacOS/CogineWork Next')
    : join(target, windows ? 'CogineWork Next.exe' : 'CogineWork Next')
  const native = globSync('node_modules/**/*.node', { cwd: app })
  assert.equal(native.length, 1)
  assert.match(native[0], /[/\\]@napi-rs[/\\]canvas-/)
  checkBinary(command, platform, arch)
  checkBinary(join(app, native[0]), platform, arch)
  const launches = [join(target, windows ? 'cw.cmd' : 'cw')]
  if (mac) launches.push(join(resources, 'cw'))
  for (const script of launches) {
    if (!windows && process.platform !== 'win32') assert.ok(statSync(script).mode & 0o111)
    assert.ok(readFileSync(script, 'utf8').includes('CogineWork Next'))
  }
  const expected = packageContents(build)
  const actual = globSync('dist/**/*', { cwd: app })
    .filter((f) => statSync(join(app, f)).isFile())
    .sort()
  const present = new Set(actual),
    wanted = new Set(expected)
  assert.deepEqual(
    actual.filter((f) => !wanted.has(f)),
    [],
    'unexpected build files',
  )
  assert.deepEqual(
    expected.filter((f) => !present.has(f)),
    [],
    'missing build files',
  )
  const fingerprint = createHash('sha256')
  let bytes = 0
  for (const name of [...expected, join('examples', 'materials', 'orders.csv')]) {
    const staged = join(app, name),
      hash = digest(staged)
    assert.equal(hash, digest(join(build, name)), name)
    fingerprint.update(name.split(sep).join('/')).update('\0').update(hash).update('\n')
    bytes += statSync(staged).size
  }
  const pkg = JSON.parse(readFileSync(join(app, 'package.json')))
  const current = JSON.parse(readFileSync(join(build, 'package.json')))
  assert.equal(pkg.version, current.version)
  assert.equal(pkg.license, current.license)
  for (const file of attributionFiles)
    assert.equal(digest(join(app, file)), digest(join(build, file)), file)
  assert.equal(pkg.main, current.main)
  assert.deepEqual(pkg.dependencies, current.dependencies)
  const signed = mac && process.platform === 'darwin'
  if (signed) execFileSync('codesign', ['--verify', '--deep', '--strict', bundle])
  return {
    target: relative(process.cwd(), target),
    platform,
    arch,
    appVersion: pkg.version,
    binaryHeaders: true,
    canvas: native[0].split(sep).at(-1),
    macSignatureVerified: signed || undefined,
    files: expected.length + 1,
    bytes,
    contentSha256: fingerprint.digest('hex'),
  }
}

if (import.meta.main) {
  const [platform, arch, path, root] = process.argv.slice(2)
  if (!platform || !arch)
    throw Error('check-package.mjs <darwin|linux|win32> <arm64|x64> [directory] [built checkout]')
  console.log(
    JSON.stringify(
      checkPackage(
        resolve(path ?? 'release/CogineWork Next-' + platform + '-' + arch),
        platform,
        arch,
        resolve(root ?? '.'),
      ),
      null,
      2,
    ),
  )
}
