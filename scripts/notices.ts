import { existsSync, globSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Plugin } from 'vite'

// Frontend dependencies (including worker-only fonts) need to carry their
// notices too. npm's production-only installation leaves these out of the app.
export function thirdPartyNotices(): Plugin {
  return {
    name: 'web-notices',
    generateBundle(_, bundle) {
      for (const name of ['LICENSE', 'NOTICE']) {
        const file = resolve(name)
        this.addWatchFile(file)
        this.emitFile({ type: 'asset', fileName: name + '.txt', source: readFileSync(file) })
      }
      const roots = new Set<string>()
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        for (const path of Object.keys(chunk.modules)) {
          const id = path.replaceAll('\\', '/')
          const match = id.match(/^([^\0?]*\/node_modules\/(?:@[^/]+\/)?[^/]+)/)
          if (match && existsSync(join(match[1]!, 'package.json'))) roots.add(resolve(match[1]!))
        }
      }
      // Some font faces occur only behind imports inside a dedicated worker.
      for (const root of globSync('node_modules/@betteroffice/*')) roots.add(resolve(root))
      const blocks = new Map<string, string>()
      for (const root of roots) {
        const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
        const label = pkg.name + '@' + pkg.version
        let block = label + '   ' + (typeof pkg.license === 'string' ? pkg.license : '')
        const names = globSync(['*', 'LICENSES/**/*'], { cwd: root, withFileTypes: true }).filter(
          (f) =>
            f.isFile() &&
            (f.parentPath !== root || /^(licen[cs]e|copyright|notice|third[-_ ]party)/i.test(f.name)),
        )
        for (const file of names.map((f) => join(f.parentPath, f.name)).sort()) {
          this.addWatchFile(file)
          block +=
            '\n\n' +
            file.slice(root.length + 1).replaceAll('\\', '/') +
            '\n' +
            readFileSync(file, 'utf8').trim()
        }
        blocks.set(label, block)
      }
      this.emitFile({
        type: 'asset',
        fileName: 'third-party.txt',
        source:
          'CogineWork Next · Web dependencies\n\n' +
          Array.from(blocks.keys())
            .sort()
            .map((k) => blocks.get(k))
            .join('\n\n' + '='.repeat(70) + '\n\n') +
          '\n',
      })
    },
  }
}
