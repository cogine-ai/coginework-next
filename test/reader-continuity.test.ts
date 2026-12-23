import test from 'node:test'
import assert from 'node:assert/strict'
import { pageProgress } from '../src/host/files/page-progress.ts'
import { comparePages } from '../src/host/files/page-source.ts'
import { pageWrite } from '../src/protocol/page.ts'
import { localOwner } from '../src/host/store.ts'
import { agent } from './fixtures/agent.ts'

const code =
  '<b id="total">0</b> 朵<button>记一朵</button><script>let n=Number(localStorage.getItem("flowers")||0);function plus(){localStorage.setItem("flowers",String(++n))}</script>'
const extended = code
  .replace('<script>', '<button>退一朵</button><script>')
  .replace('</script>', ';function minus(){if(n)localStorage.setItem("flowers",String(--n))}</script>')
const next = extended.replaceAll('朵', '束')
const phone = { subject: 'phone', access: 'view' as const }
test('literal read shape and unchanged labels, including rendered strings, are required for automatic carry', () => {
  assert.ok(comparePages(code, extended, ['flowers']).compatible)
  assert.ok(!comparePages(code, next, ['flowers']).compatible)
  assert.ok(!comparePages(code, code.replace('Number', 'JSON.parse'), ['flowers']).compatible)
  assert.ok(!comparePages(code, extended, ['other']).compatible)
  const dynamic =
    '<script>const k="n";let n=localStorage.getItem(k);output.textContent=n+"公里";</script>'
  assert.ok(comparePages(dynamic, dynamic + '<button>添加</button>', ['n']).compatible)
  assert.ok(!comparePages(dynamic, dynamic.replace('公里', '米'), ['n']).compatible)
  assert.ok(!comparePages(code, code.replace('total', 'price'), ['flowers']).compatible)
  assert.deepEqual(comparePages(code, code.replaceAll('flowers', 'vases'), ['flowers']).rename, {
    from: 'flowers',
    to: 'vases',
  })
})

test('each reader can carry one checked snapshot, independently edit both editions, and opt out without resurrection', async (t) => {
  const a = await agent(t, (_, i) =>
    !i ? { tool: 'write_document', args: { name: 'catalogue.html', body: code } } : { text: '好了。' },
  )
  const taskId = a.send({
    kind: 'task.start',
    agentId: 'default',
    text: '做个网页 catalogue.html。',
  }).taskId!
  await a.result(taskId)
  const artifactId = a.work.item(taskId).artifacts[0]!.id
  const page = (version: number) => ({ artifactId, version })
  const edit = (version: number, text: string) =>
    a.send({ kind: 'artifact.edit', artifactId, taskId, version, text })
  const get = (v: number, actor: typeof localOwner = localOwner) => pageProgress(a.db, actor, page(v))
  const save = (version: number, value: string, revision = 0, actor: typeof localOwner = localOwner) =>
    pageProgress(a.db, actor, page(version), { entries: [['flowers', value]], revision })
  save(1, '314')
  save(1, '19', 0, phone)
  edit(1, extended)
  const cursor = a.db.cursor
  const carry = get(2).carry!
  assert.equal(carry.compatible, true)
  assert.deepEqual(get(2).entries, [])
  assert.deepEqual(get(2, { subject: 'other', access: 'view' }), { revision: 0, entries: [] })
  save(1, '321', 1)
  assert.throws(
    () =>
      pageProgress(a.db, localOwner, page(2), { choice: 'resume', from: 1, revision: carry.revision }),
    /另一处/,
  )
  const resumed = pageProgress(a.db, localOwner, page(2), { choice: 'resume', from: 1, revision: 2 })
  assert.equal(resumed.resumedFrom, 1)
  assert.deepEqual(resumed.entries, [['flowers', '321']])
  assert.deepEqual(
    pageProgress(a.db, phone, page(2), { choice: 'resume', from: 1, revision: 1 }).entries,
    [['flowers', '19']],
  )
  save(2, '711', 1)
  assert.throws(
    () => pageProgress(a.db, localOwner, page(2), { choice: 'empty', from: 1, revision: 2 }),
    /另一处/,
  )
  assert.deepEqual(get(1).entries, [['flowers', '321']])
  assert.equal(cursor, a.db.cursor)
  edit(2, next)
  const review = get(3)
  assert.equal(review.carry?.compatible, false)
  assert.throws(
    () => pageProgress(a.db, localOwner, page(3), { choice: 'resume', from: 2, revision: 2 }),
    /先确认/,
  )
  assert.throws(() => save(3, '0'), /另一处/)
  assert.deepEqual(
    pageProgress(a.db, localOwner, page(3), { choice: 'empty', from: 2, revision: 2 }).entries,
    [],
  )
  assert.equal(get(3).revision, 1)
  assert.equal(get(3).carry, undefined)
  assert.deepEqual(get(2).entries, [['flowers', '711']])
  edit(3, next.replaceAll('flowers', 'bunches'))
  assert.equal(get(4).carry, undefined)
  const offer = get(4, phone).carry!
  assert.equal(offer.from, 2)
  assert.equal(offer.rename?.to, 'bunches')
  assert.deepEqual(
    pageProgress(a.db, phone, page(4), { choice: 'copy', from: 2, revision: 1 }).entries,
    [['bunches', '19']],
  )
  assert.equal(get(4).revision, 0)
  assert.ok(
    !pageWrite.safeParse({ choice: 'copy', from: 2, revision: 1, entries: [['flowers', '6']] }).success,
  )
  assert.ok(!JSON.stringify(a.work.item(taskId)).includes('"flowers","711"'))
})

test('automatic carry distinguishes additive interaction from work performed when the document opens', () => {
  const add = (text: string) => code.replace('</script>', ';' + text + '</script>')
  const auto = (doc: string) => comparePages(code, doc, ['flowers']).compatible
  assert.ok(auto(add('function clearAll(){n=0;localStorage.clear()}')))
  assert.ok(!auto(add('localStorage.clear()')))
  assert.ok(!auto('<body onload="localStorage.clear()">' + code + '</body>'))
  assert.ok(!auto(code + '<img src="data:," onerror="localStorage.clear()">'))
  assert.ok(!auto(code + '<input autofocus onfocus="localStorage.clear()">'))
  assert.ok(!auto(code + '<p id="total"></p>'))
  assert.ok(!auto(code + '<style>#total::after{content:"千朵"}</style>'))
  assert.ok(auto(code + '<button onclick="localStorage.clear()">重置</button>'))
  assert.ok(!auto(add('n=n*1000;localStorage.setItem("flowers",String(n))')))
  assert.ok(!auto(add('function plus(){n--}')))
  assert.ok(!auto(add('function onload(){n=0}')))
  assert.ok(!auto(add('function accidental(')))
  assert.ok(!auto(add('document.getElementById("total").onclick=()=>{n=0}')))
  assert.ok(
    auto(
      add('document.getElementById("reset").onclick=()=>{n=0}').replace(
        '<script>',
        '<button id="reset">归零</button><script>',
      ),
    ),
  )
  const expr = code.replace('getItem("flowers")', 'getItem("flowers"+unit)')
  assert.ok(!comparePages(expr, expr + '<button>续记</button>', ['flowers']).compatible)
  const css = code + '<style>#total::after{content:"千克"}</style>'
  assert.ok(!comparePages(css, css.replace('千克', '克'), ['flowers']).compatible)
})
