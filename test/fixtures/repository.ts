import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { devNull } from 'node:os'

export function repository(cwd: string) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + devNull, ...args], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: devNull,
      },
    }).trim()
  const folder = join(cwd, '月 报')
  mkdirSync(folder, { recursive: true })
  const name = '客户[1] 报价.txt'
  const write = (s: string) => writeFileSync(join(folder, name), s + '\n')
  git('init', '-q', '-b', 'work')
  write('报价 42')
  writeFileSync(join(folder, '客户1 报价.txt'), '无方括号\n')
  git('add', '.')
  git(
    '-c',
    'user.name=Workbench Test',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-q',
    '-m',
    'Initial copy',
  )
  write('暂存 57')
  git('add', '.')
  write('当前 63')
  writeFileSync(join(folder, '客户1 报价.txt'), '不要混入其他文件\n')
  writeFileSync(join(cwd, name), '目录以外的报价\n')
  writeFileSync(join(folder, '新建.txt'), '备注一\n备注二')
  writeFileSync(join(folder, '.private'), '非公开内容')
  return { git, folder, name, write }
}
