// Resolve the installation, never the user's current directory. Preserve the
// latter for relative file arguments and for editors that launch via stdio.
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'

const posix = `#!/bin/sh
set -eu
self=$0
while [ -L "$self" ]; do
  target=$(readlink "$self")
  case $target in
    /*) self=$target ;;
    *) self=$(dirname "$self")/$target ;;
  esac
done
root=$(CDPATH='' cd -P "$(dirname "$self")" && pwd)
`
const run = posix + 'export ELECTRON_RUN_AS_NODE=1\n'

export function writeLaunchers(target, platform) {
  const save = (file, text) => writeFileSync(join(target, file), text, { mode: 0o755, flag: 'wx' })
  if (platform === 'win32') {
    // This launcher is for interactive terminals. Editor configurations spawn
    // the exe directly with an argument array so they never pass through cmd.
    save(
      'cw.cmd',
      [
        '@echo off',
        'setlocal DisableDelayedExpansion',
        'set "ELECTRON_RUN_AS_NODE=1"',
        '"%~dp0CogineWork Next.exe" "%~dp0resources\\app\\dist\\host\\main.js" %*',
        'exit /b %errorlevel%',
        '',
      ].join('\r\n'),
    )
  } else if (platform === 'darwin') {
    const file = 'CogineWork Next.app/Contents/Resources/cw'
    save(file, run + 'exec "$root/../MacOS/CogineWork Next" "$root/app/dist/host/main.js" "$@"\n')
    save('cw', posix + 'exec "$root/' + file + '" "$@"\n')
  } else if (platform === 'linux') {
    save('cw', run + 'exec "$root/CogineWork Next" "$root/resources/app/dist/host/main.js" "$@"\n')
  } else throw Error('Unsupported launcher target')
}
