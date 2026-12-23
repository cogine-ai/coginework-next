import { globSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

// Shared by the two disposable production stages. Keep CJS and ESM Node
// entry points, licenses, native binaries and every supported CPU fallback.
export function compactRuntime(stage) {
  const cwd = join(stage, 'node_modules')
  const extras = [
    '**/*.map',
    '**/*.d.ts',
    '**/*.d.mts',
    '**/*.d.cts',
    // Browser builds. The SDK resolves to lib/index.js in the host worker.
    '@larksuiteoapi/node-sdk/es/**',
    'docx/dist/*.{umd.cjs,iife.js}',
    'pdfjs-dist/{build,web,legacy/web,types}/**',
    // The compact language data is sufficient. Keep BOTH Node loader families:
    // Tesseract.js 7.0.0 can load a general SIMD core even under OEM.LSTM_ONLY.
    // Only browser scripts with inlined WebAssembly are redundant.
    '@tesseract.js-data/{eng,chi_sim}/4.0.0/**',
    'tesseract.js-core/*.wasm.js',
  ]
  let bytes = 0
  for (const path of new Set(globSync(extras, { cwd, withFileTypes: false }))) {
    const name = join(cwd, path)
    const s = statSync(name)
    if (!s.isFile() || /licen[cs]e|notice|copying/i.test(path.split(/[\\/]/).at(-1))) continue
    bytes += s.size
    rmSync(name)
  }
  for (const required of [
    '@larksuiteoapi/node-sdk/lib/index.js',
    'pdfjs-dist/legacy/build/pdf.mjs',
    'pdfjs-dist/legacy/build/pdf.worker.mjs',
    'docx/dist/index.mjs',
    'docx/dist/index.cjs',
    ...['eng', 'chi_sim'].map(
      (code) => '@tesseract.js-data/' + code + '/4.0.0_best_int/' + code + '.traineddata.gz',
    ),
    ...['', '-simd', '-relaxedsimd'].flatMap((variant) =>
      ['', '-lstm'].flatMap((family) =>
        ['.js', '.wasm'].map((ext) => 'tesseract.js-core/tesseract-core' + variant + family + ext),
      ),
    ),
  ]) {
    if (!statSync(join(cwd, required)).size) throw Error('Empty ' + required)
  }
  console.log(
    'Production dependencies: omitted ' + bytes + ' bytes of development and alternate builds',
  )
}
