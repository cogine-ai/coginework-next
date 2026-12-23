import { attributionFiles, copyRuntime } from './package-contents.mjs'
import { checkPackage } from './check-package.mjs'
import { compactRuntime } from './compact-runtime.mjs'
import { writeLaunchers } from './desktop-cli.mjs'
import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'

const {
  values: { platform, arch },
} = parseArgs({
  options: {
    platform: { type: 'string', default: process.platform },
    arch: { type: 'string', default: process.arch },
  },
})
if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch))
  throw Error('Unsupported target')
const root = mkdtempSync(join(tmpdir(), 'coginework-package-'))
const app = join(root, 'app')
const name = 'CogineWork Next'
const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const release = resolve('release')
try {
  // Allowlist files. A workspace, app profile, credentials and dev dependencies
  // must never leak into the distribution, even when invoked in a dirty checkout.
  mkdirSync(app)
  for (const file of ['package.json', 'package-lock.json']) copyFileSync(file, join(app, file))
  const args = [
    'ci',
    '--omit=dev',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--os=' + platform,
    '--cpu=' + arch,
  ]
  if (platform === 'linux') args.push('--libc=glibc')
  if (!process.env.npm_execpath) throw Error('Run using npm run package:desktop')
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd: app, stdio: 'inherit' })
  rmSync(join(app, 'package-lock.json'))
  compactRuntime(app)
  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify(
      {
        name: pkg.name,
        productName: name,
        version: pkg.version,
        license: pkg.license,
        main: pkg.main,
        private: true,
        type: 'module',
        description: pkg.description,
        dependencies: pkg.dependencies,
      },
      null,
      2,
    ),
  )
  for (const file of attributionFiles) {
    copyFileSync(file, join(app, file))
    chmodSync(join(app, file), 0o644)
  }
  const sample = join(app, 'examples/materials/orders.csv')
  mkdirSync(join(app, 'examples/materials'), { recursive: true })
  copyFileSync('examples/materials/orders.csv', sample)
  chmodSync(sample, 0o644)
  copyRuntime(app)
  for (const path of [
    'dist/host/main.js',
    'dist/desktop/main.js',
    'dist/desktop/preload.cjs',
    'dist/web/index.html',
    'examples/materials/orders.csv',
    'node_modules/@earendil-works/pi-durable/package.json',
    'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
    'node_modules/@tesseract.js-data/chi_sim/4.0.0_best_int/chi_sim.traineddata.gz',
  ]) {
    if (!existsSync(join(app, path))) throw Error('Missing ' + path)
  }
  const icon = resolve('build/icons/cogine')
  const [target] = await packager({
    dir: app,
    out: release,
    name,
    appBundleId: 'ai.cogine.work.next',
    appVersion: pkg.version,
    platform,
    arch,
    electronVersion: pkg.devDependencies.electron,
    download: process.env.electron_config_cache
      ? { cacheRoot: process.env.electron_config_cache }
      : undefined,
    overwrite: true,
    prune: false,
    asar: false,
    ...(platform === 'darwin'
      ? {
          icon: icon + '.icns',
          extendInfo: { CFBundleDisplayName: name, NSHighResolutionCapable: true },
        }
      : {}),
    ...(platform === 'win32'
      ? {
          icon: icon + '.ico',
          win32metadata: { ProductName: name, FileDescription: pkg.description, CompanyName: 'Cogine' },
        }
      : {}),
  })
  if (!target) throw Error('No packaged output')
  writeLaunchers(target, platform)
  if (platform === 'darwin' && process.platform === 'darwin') {
    const bundle = join(target, name + '.app')
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', bundle], {
      stdio: 'inherit',
    })
    console.log('Local ad-hoc signature only. Not notarized.')
  }
  console.log(checkPackage(target, platform, arch))
  console.log(target)
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
