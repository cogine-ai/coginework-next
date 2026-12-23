/** Advertised by the desktop main process only. No endpoint credential or
 * inherited environment is included. Editors spawn the actual executable. */
export type DesktopLaunch = {
  command: string
  entry: string
  home: string
  cli?: string
  shell: 'sh' | 'powershell'
}

export function integrationConfig(install: DesktopLaunch, via: 'mcp' | 'acp', name: string) {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) return
  const stdio = {
    command: install.command,
    args: [install.entry, via, '--client', name, '--home', install.home],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  }
  return JSON.stringify(via === 'mcp' ? { mcpServers: { coginework: stdio } } : stdio, null, 2)
}

export function terminalStatus({ cli, home, shell }: DesktopLaunch) {
  if (!cli) return
  const windows = shell === 'powershell'
  const quote = (value: string) => "'" + value.replaceAll("'", windows ? "''" : "'\\''") + "'"
  return (windows ? '& ' : '') + quote(cli) + ' status --home ' + quote(home)
}
