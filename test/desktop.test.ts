import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { chmodSync, writeFileSync } from 'node:fs'
import { temp } from './helpers.ts'
import { integrationConfig, terminalStatus, type DesktopLaunch } from '../src/protocol/desktop.ts'

const windows: DesktopLaunch = {
  command: 'C:\\Program Files\\CogineWork Next\\CogineWork Next.exe',
  entry: 'C:\\Program Files\\CogineWork Next\\resources\\app\\dist\\host\\main.js',
  home: "D:\\工作资料\\Team's files",
  shell: 'powershell',
  cli: 'C:\\Program Files\\CogineWork Next\\cw.cmd',
}

test('editor setup spawns the binary with a scoped argument array, independent of the shell', () => {
  for (const via of ['mcp', 'acp'] as const) {
    const config = JSON.parse(integrationConfig(windows, via, 'agent-a')!)
    const command = via === 'mcp' ? config.mcpServers.coginework : config
    assert.deepEqual(command, {
      command: windows.command,
      args: [windows.entry, via, '--client', 'agent-a', '--home', windows.home],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    })
    for (const bad of ['', 'a b', '%path%', 'a\nb', 'a'.repeat(65), 'other --workspace']) {
      assert.equal(integrationConfig(windows, via, bad), undefined)
    }
  }
  assert.equal(
    terminalStatus(windows),
    "& 'C:\\Program Files\\CogineWork Next\\cw.cmd' status --home 'D:\\工作资料\\Team''s files'",
  )
  assert.equal(terminalStatus({ ...windows, cli: undefined }), undefined)
})

test(
  'copying the terminal command preserves quoted paths and literal shell syntax',
  { skip: process.platform === 'win32' },
  (t) => {
    const cli = join(temp(t), "启动器's $1")
    const home = "目录 A 'B' ~/[] $HOME (2)"
    writeFileSync(cli, '#!/bin/sh\nprintf "%s\\n" "$@"\n')
    chmodSync(cli, 0o700)
    const command = terminalStatus({ ...windows, cli, home, shell: 'sh' })
    assert.equal(
      execFileSync('/bin/sh', ['-c', command!], { encoding: 'utf8' }),
      'status\n--home\n' + home + '\n',
    )
  },
)
