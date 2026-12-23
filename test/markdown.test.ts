import assert from 'node:assert/strict'
import test from 'node:test'
import { marked } from 'marked'
import { streamParser } from '../web/markdown-stream.ts'

const complex = [
  '# 摘要\n\n成交 8 笔\n\n| 区域 | 净额 |\n|:--|--:|\n| A\\|B | 2,300 |\n| 其余 | **350** |\n\n来源已核对。\n\n下一项\n',
  '先核对。\n\n```ts\nconst a = "  "\n\nconst b = "## 标题"\n\n```\n\n完成\n\n> 收到\n>\n> 复核。\n',
  '- [x] 第一项\n  - 子项\n\n    详情\n\n  - 继续\n\n- [ ] 第二项\n\n正文\n\n下文\n\n末行',
  '1. 一\n2. 二\n\n   `内联`\n\n       代码\n\n3. 三\n\n收尾\n\n新开\n\n明日',
  '[原文][a]\n\n段落。[名称][]\n\n第三段\n\n第四段\n\n[a]: https://example.org "示例"\n[名称]: /text\n',
  '最初\n\n## 另一个\n\n标题\n====\n\n-----\n\n<script>\n\nnever()\n\n</script>\n\n用 &amp; 连接。',
  '> 引用\n> 1. 收件\n>\n> 2. 对账\n\n末段\n\n    缩进后\n\n    代码\n\n尾声。',
  '开头🙂\r\n\r\n中间\r\n\r\n```shell\r\necho 1\r\n\r\n```\r\n\r\n结束\n\n下一条',
  '引用 [a]\n\n结束上一条。\n\n未完成的图 ![照片](https://example.org/a\n\n最后\n\n[a]: https://example.org',
]

test('each streaming prefix renders the same block structure as whole-document GFM', () => {
  const parse = streamParser()
  for (const sample of complex) {
    for (let end = 1; end <= sample.length; end++) {
      const text = sample.slice(0, end)
      assert.deepEqual(parse(text, true), [...marked.lexer(text)], JSON.stringify(text))
    }
    assert.deepEqual(parse(sample, false), [...marked.lexer(sample)])
  }
})
test('completed blocks keep identity. Replacement, references and final delivery get a fresh parse', () => {
  const parse = streamParser()
  const lead = '[核对][link]\n\n## 数据\n\n|名称|数字|\n|---|---|\n|a|1|\n\n正在写'
  const a = parse(lead, true)
  const b = parse(lead + '入', true)
  assert.equal(a[0], b[0])
  assert.notEqual(a.at(-1), b.at(-1))
  const c = lead + '入\n\n[link]: https://example.org'
  assert.deepEqual(parse(c, true), [...marked.lexer(c)])
  const other = '换一段\n\n**已改**'
  assert.deepEqual(parse(other, true), [...marked.lexer(other)])
  assert.deepEqual(parse(other + '完毕', false), [...marked.lexer(other + '完毕')])
})
