// Package only Node modules that still have a source, plus the current Vite
// build. tsc doesn't remove old outputs after a move. Development sourcemaps,
// unrelated files in dist/ and originals with a compressed copy stay out.
import { globSync, existsSync, copyFileSync, mkdirSync, lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const attributionFiles = ['LICENSE', 'NOTICE', 'THIRD_PARTY_NOTICES.txt']

export function packageContents(root) {
  const entries = []
  for (const name of globSync('src/{desktop,host,protocol}/**/*.{ts,cts,mts}', { cwd: root })) {
    if (/\.d\.[cm]?ts$/.test(name)) continue
    entries.push(name.replace(/^src/, 'dist').replace(/ts$/, 'js'))
  }
  for (const name of globSync('dist/web/**/*', { cwd: root })) {
    const path = join(root, name)
    if (lstatSync(path).isDirectory() || name.endsWith('.map') || existsSync(path + '.gz')) continue
    entries.push(name)
  }
  for (const file of entries) {
    if (!lstatSync(join(root, file)).isFile()) throw Error('Missing regular build output ' + file)
  }
  return entries.sort()
}

export function copyRuntime(app) {
  for (const file of packageContents(process.cwd())) {
    const target = join(app, file)
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(file, target)
  }
}
