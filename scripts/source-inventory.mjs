// Local inventory. Neither installs packages nor contacts a registry.
// Read the lock, the packages installed on this host, and the built web
// notice separately. A development dependency may still reach the browser.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, join, relative, sep } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const target = resolve(process.argv[2] ?? 'artifacts/sources')
const read = (name) => readFileSync(join(root, name))
const hash = (value) => createHash('sha256').update(value).digest('hex')
const lock = JSON.parse(read('package-lock.json')).packages
const project = lock['']
const pkg = JSON.parse(read('package.json'))
assert.equal(project.license, pkg.license, 'Lockfile license differs from package.json')
assert.equal(project.version, pkg.version, 'Lockfile version differs from package.json')
const web = read('dist/web/third-party.txt')
const included = new Set(
  web
    .toString('utf8')
    .split(/\n={70}\n/)
    .map((block) => {
      const label = block
        .replace(/^CogineWork Next · Web dependencies\s*/, '')
        .trim()
        .split('\n')[0]
        .split('   ')[0]
      assert.match(label, /.+@.+/, 'Unrecognized web notice')
      return label
    }),
)
const found = new Set(),
  texts = new Map()
function noticeFiles(dir, base = dir) {
  const names = []
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const name = join(dir, f.name)
    if (
      f.isDirectory() &&
      (base !== dir || /^(licen[cs]es|third[-_ ]party(?:[-_ ]notices)?|notices)$/i.test(f.name))
    ) {
      names.push(...noticeFiles(name, base))
    } else if (
      f.isFile() &&
      (base !== dir ||
        /^(licen[cs]e|copying|copyright|notice|third[-_ ]party|ofl|unlicen[cs]e)/i.test(f.name))
    ) {
      names.push(relative(base, name).split(sep).join('/'))
    }
  }
  return names.sort()
}
const entries = []
for (const location of Object.keys(lock).filter(Boolean).sort()) {
  const p = lock[location]
  const name = p.name ?? location.split('node_modules/').at(-1)
  const exact = name + '@' + p.version
  const dir = resolve(root, location)
  assert(dir.startsWith(join(root, 'node_modules') + sep) && !p.link, 'Expected locked dependencies')
  const registry = new URL(p.resolved)
  assert(
    registry.origin === 'https://registry.npmjs.org' &&
      !registry.username &&
      !registry.password &&
      !registry.search &&
      !registry.hash,
    'Check dependency source before sharing',
  )
  assert.match(p.integrity, /^sha512-/)
  const installed = existsSync(join(dir, 'package.json'))
  assert(installed || p.optional, 'Missing dependency. Install with npm ci first: ' + exact)
  const entry = {
    name,
    version: p.version,
    location,
    direct:
      Object.hasOwn(project.dependencies, name) || Object.hasOwn(project.devDependencies, name)
        ? location === 'node_modules/' + name
        : false,
    license: p.license ?? null,
    dev: !!p.dev,
    optional: !!p.optional,
    installed,
    url: p.resolved,
    integrity: p.integrity,
    webNotice: included.has(exact),
    notices: [],
  }
  if (entry.webNotice) found.add(exact)
  entries.push(entry)
  if (!installed) continue
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json')))
  assert.equal(pkg.version, p.version, location)
  assert.equal(pkg.name, name, location)
  const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
  if (
    repo &&
    /^(?:git\+)?https?:\/\/github.com\/[\w.-]+\/[\w.-]+\/?$|^git:\/\/github.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/i.test(
      repo,
    )
  )
    entry.repository = repo.replace(/^(?:git\+)?(?:git|https?):/, 'https:').replace(/\.git\/?$/, '')
  for (const path of noticeFiles(dir)) {
    const bytes = readFileSync(join(dir, path))
    const sha = hash(bytes)
    entry.notices.push({ path, sha256: sha })
    texts.set(sha, bytes)
  }
  if (!entry.notices.some((n) => /^(?:licen[cs]e|copying|unlicen[cs]e)(?:[._ -]|$)/i.test(n.path))) {
    // Some old packages keep the entire MIT text in their README.
    const readme = join(dir, 'README.md')
    if (existsSync(readme)) {
      const body = readFileSync(readme, 'utf8')
      const clause = body.match(
        /^(?:#+\s*)?licen[cs]e\s*[\r\n][\s\S]{0,1200}?Permission is hereby granted[\s\S]{0,4000}?DEALINGS\s+IN\s+THE\s+SOFTWARE\./im,
      )
      if (clause) {
        const bytes = Buffer.from(clause[0])
        entry.notices.push({ path: 'README.md', section: 'License', sha256: hash(bytes) })
        texts.set(hash(bytes), bytes)
      }
    }
  }
  if (
    !entry.notices.some(
      (n) => n.section || /^(?:licen[cs]e|copying|unlicen[cs]e)(?:[._ -]|$)/i.test(n.path),
    )
  )
    entry.check = 'locate upstream text'
}
assert.deepEqual(found, included, 'Web notice does not match lock')
const summary = {
  node: process.version,
  platform: process.platform + '-' + process.arch,
  lockSHA256: hash(read('package-lock.json')),
  webSHA256: hash(web),
  locked: entries.length,
  installed: entries.filter((e) => e.installed).length,
  direct: entries.filter((e) => e.direct).length,
  production: entries.filter((e) => !e.dev).length,
  webNotice: found.size,
  uniqueTexts: texts.size,
  check: entries.filter((e) => e.check).length,
}
const file = (name, data) => writeFileSync(join(target, name), data, { flag: 'wx' })
mkdirSync(resolve(target, '..'), { recursive: true })
mkdirSync(target)
mkdirSync(join(target, 'texts'))
for (const [sha, bytes] of texts) file('texts/' + sha + '.txt', bytes)
file('web-notices.txt', web)
for (const name of ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.txt']) file(name, read(name))
file('dependencies.json', JSON.stringify({ summary, entries }, null, 2) + '\n')
const line = (fields) => fields.map((value) => String(value ?? '').replace(/[\r\n\t]/g, ' ')).join('\t')
file(
  'dependencies.tsv',
  [
    line([
      'locked path',
      'version',
      'declared license',
      'direct',
      'dev',
      'optional',
      'installed',
      'web notice',
      'notice count',
      'check',
      'registry',
    ]),
    ...entries.map((e) =>
      line([
        e.location,
        e.version,
        e.license,
        e.direct,
        e.dev,
        e.optional,
        e.installed,
        e.webNotice,
        e.notices.length,
        e.check,
        e.url,
      ]),
    ),
  ].join('\n') + '\n',
)
console.log(JSON.stringify(summary, null, 2))
