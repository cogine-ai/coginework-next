import type { Plugin } from 'vite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { zipSync } from 'fflate'
import ts from 'typescript'

// Use the same extension in dev and packaged builds. The scripts must remain
// separate modules so the injected function doesn't capture bundler helpers.
export function browserArchive(): Plugin {
  return {
    name: 'browser-archive',
    generateBundle() {
      const files: Record<string, Uint8Array> = {}
      const read = (path: string) => {
        this.addWatchFile(resolve(path))
        return readFileSync(path)
      }
      for (const name of ['manifest.json', 'popup.html', 'popup.css'])
        files[name] = read('browser/' + name)
      for (const locale of ['en', 'zh_CN', 'zh_TW']) {
        const source = locale === 'zh_TW' ? 'zh_CN' : locale
        files['_locales/' + locale + '/messages.json'] = read(
          'browser/_locales/' + source + '/messages.json',
        )
      }
      for (const name of ['LICENSE', 'NOTICE']) files[name] = read(name)
      files['icon.png'] = read('web/public/icon-192.png')
      for (const name of ['extract', 'operate', 'popup', 'worker']) {
        const source = read('src/browser/' + name + '.ts')
        const compiled = ts.transpileModule(source.toString('utf8'), {
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2024,
            rewriteRelativeImportExtensions: true,
          },
        })
        files[name + '.js'] = Buffer.from(compiled.outputText)
      }
      this.emitFile({
        type: 'asset',
        fileName: 'coginework-browser.zip',
        source: zipSync(files, { mtime: new Date(2000, 0, 1) }),
      })
    },
  }
}
