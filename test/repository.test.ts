import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import test from 'node:test'
import { marked } from 'marked'
import { releaseVersion } from '../src/host/version.ts'

const read = (file: string) => readFileSync(file, 'utf8')

test('source release metadata and the unmodified Apache-2.0 text agree', () => {
  const pkg = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(pkg.license, 'Apache-2.0')
  assert.equal(lock.packages[''].license, pkg.license)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.equal(lock.version, pkg.version)
  assert.equal(releaseVersion, pkg.version)
  assert.equal(JSON.parse(read('browser/manifest.json')).version, pkg.version)
  // https://www.apache.org/licenses/LICENSE-2.0.txt
  assert.equal(
    createHash('sha256').update(read('LICENSE')).digest('hex'),
    'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
  )
  assert.ok(read('NOTICE').includes('CogineWork Next'))
  assert.ok(read('THIRD_PARTY_NOTICES.txt').includes('Pi ' + pkg.dependencies['@earendil-works/pi-ai']))
  assert.ok(
    read('CHANGELOG.md')
      .split('\n')
      .includes('## ' + pkg.version),
  )
  for (const file of ['README.md', 'README.zh-CN.md']) {
    assert.ok(read(file).includes('v' + pkg.version), file)
    assert.ok(read(file).includes(read('.nvmrc').trim()), file)
  }
})

test('PowerPoint exports share the host image-size dependency', () => {
  // Updating an npm override alone can leave a stale nested copy in the lockfile.
  const { packages } = JSON.parse(read('package-lock.json'))
  assert.equal(packages['node_modules/image-size'].version, packages[''].dependencies['image-size'])
  assert.equal(packages['node_modules/pptxgenjs/node_modules/image-size'], undefined)
})

test('local links, screenshot paths and section references in the guides resolve', () => {
  const sections = new Map<string, Set<string>>()
  const links: [string, string][] = []
  for (const file of globSync([
    '*.md',
    'docs/**/*.md',
    'examples/**/*.md',
    '.agents/**/*.md',
    '.github/**/*.md',
  ])) {
    const headings = new Set<string>()
    sections.set(resolve(file), headings)
    marked.walkTokens(marked.lexer(read(file)), (token) => {
      if (token.type === 'heading') {
        // Plain-text Markdown headings used in the guides, including Chinese.
        headings.add(
          token.text
            .toLowerCase()
            .replace(/[^\p{L}\p{N}_ -]/gu, '')
            .replaceAll(' ', '-'),
        )
      } else if (token.type === 'link' || token.type === 'image') {
        links.push([file, token.href])
      } else if (token.type === 'html') {
        for (const match of token.raw.matchAll(/\b(?:href|src)=["']([^"']+)["']/g))
          links.push([file, match[1]!])
      }
    })
  }
  for (const [file, href] of links) {
    if (/^(https?:|mailto:)/i.test(href)) continue
    const [path, fragment] = href.split('#')
    const dest = path ? resolve(dirname(file), decodeURIComponent(path)) : resolve(file)
    const label = file + ' → ' + href
    assert.ok(dest === process.cwd() || dest.startsWith(process.cwd() + sep), label)
    assert.ok(existsSync(dest), label)
    if (fragment && sections.has(dest))
      assert.ok(sections.get(dest)!.has(decodeURIComponent(fragment)), label)
  }
})
