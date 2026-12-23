import { readFileSync, writeFileSync } from 'node:fs'

const [file, start, output] = process.argv.slice(2)
if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(start)) throw new Error('请用 24 小时制指定开场时间')
const [header, ...rows] = readFileSync(file, 'utf8')
  .replace(/^\uFEFF/, '')
  .trim()
  .split(/\r?\n/)
if (header !== '片名,片长,休息' || !rows.length) throw new Error('请检查片单列名和内容')
const [hour, minute] = start.split(':').map(Number)
let at = hour * 60 + minute
const pair = (n) => String(n).padStart(2, '0')
const clock = () => (at >= 1440 ? '次日 ' : '') + pair(Math.floor(at / 60) % 24) + ':' + pair(at % 60)
const table = ['# 放映安排', '', '| 片名 | 开始 | 结束 |', '| --- | --- | --- |']
for (const [index, row] of rows.entries()) {
  const values = row.split(',')
  const [name, length, pause] = values
  if (values.length !== 3 || !name || !/^[1-9]\d{0,2}$/.test(length) || !/^\d{1,2}$/.test(pause))
    throw new Error('请核对第 ' + (index + 2) + ' 行')
  const begin = clock()
  at += Number(length)
  if (at - (hour * 60 + minute) > 1440) throw new Error('片单超过一天，请拆分排期')
  table.push('| ' + name.replaceAll('|', '\\|') + ' | ' + begin + ' | ' + clock() + ' |')
  if (index + 1 < rows.length) at += Number(pause)
}
writeFileSync(output, table.join('\n') + '\n')
console.log(rows.length + ' 场，末场结束于 ' + clock())
