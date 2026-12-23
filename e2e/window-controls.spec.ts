import { test, expect, type Page } from '@playwright/test'
import { operate } from '../src/browser/operate.ts'
import {
  windowResult,
  requestSchema,
  type WindowRequest,
  type WindowSnapshot,
  type WindowAction,
  type WindowSearch,
} from '../src/protocol/window.ts'

async function dispatch(page: Page, r: WindowRequest) {
  const request = requestSchema.parse(r)
  const result = await page.evaluate(
    '(' + operate.toString() + ')(' + JSON.stringify(request) + ',location.origin)',
  )
  return windowResult.parse(result)
}
async function inspect(page: Page, view: WindowSearch = {}) {
  const r = await dispatch(page, { id: 'check', action: 'inspect', ...view })
  expect(r.state).toBe('ok')
  return r.snapshot!
}
async function act(page: Page, before: WindowSnapshot, a: WindowAction) {
  const r = await dispatch(page, { id: 'go', before, ...a })
  expect(r.state).toBe('ok')
  return r.snapshot!
}

test('locate a late native choice, an aria-labelledby field and a contenteditable note, then verify the saved row', async ({
  page,
}) => {
  const buttons = Array.from({ length: 99 }, (_, i) => '<button>楼层 ' + i + '</button>').join('')
  const options = Array.from(
    { length: 76 },
    (_, i) => '<option value="bin-' + i + '">舱位 ' + i + '</option>',
  ).join('')
  await page.setContent(
    buttons +
      '<form><label for="compartment">装舱位置</label><select id="compartment" name="slot">' +
      options +
      '</select>' +
      '<div id="topic">冷藏</div><span id="desc">编号</span><input id="tag" aria-labelledby="topic desc">' +
      '<div role="textbox" contenteditable="true" style="min-height:22px" aria-label="押运备注" id="memo"></div>' +
      '<button>确认上船</button></form><output id="status"></output><script>' +
      'window.rows=[];document.querySelector("form").onsubmit=e=>{e.preventDefault();window.rows.push([e.target.slot.value,tag.value,memo.innerText]);document.getElementById("status").innerText="回执 SN-703"};</script>',
  )
  const first = await inspect(page)
  expect(first.matches).toBe(103)
  expect(first.next).toBe(80)
  const rest = await inspect(page, { offset: first.next })
  const slot = rest.controls.find((c) => c.label === '装舱位置')!
  expect(slot.id).toBe('100')
  expect(slot.matches).toBe(76)
  expect(slot.nextOption).toBe(30)
  const middle = await inspect(page, { choice: slot.id, optionOffset: slot.nextOption })
  expect(middle.controls[0]?.nextOption).toBe(60)
  const target = await inspect(page, { choice: slot.id, option: '位 73' })
  expect(target.controls[0]!.options).toEqual(['舱位 73'])
  const selected = await act(page, target, { action: 'select', control: slot.id, text: '舱位 73' })
  expect(selected.readback).toMatchObject({ status: 'matched', value: '舱位 73' })
  for (const [query, value] of [
    ['冷藏 编号', 'ACH-33'],
    ['押运备注', '只能横放'],
  ] as const) {
    const hit = await inspect(page, { query })
    expect(hit.controls).toHaveLength(1)
    const filled = await act(page, hit, { action: 'fill', control: hit.controls[0]!.id, text: value })
    expect(filled.readback).toMatchObject({ status: 'matched', value })
  }
  const submit = await inspect(page, { query: '上船' })
  const receipt = await act(page, submit, { action: 'click', control: submit.controls[0]!.id })
  expect(receipt.feedback).toContain('SN-703')
  expect(await page.evaluate('window.rows')).toEqual([['bin-73', 'ACH-33', '只能横放']])
})
test('a separate popup/listbox has a distinct open step, targeted options and actual readback', async ({
  page,
}) => {
  await page.setContent(
    '<span id="label">装配线</span><button id="menu" role="combobox" aria-labelledby="label" aria-controls="popup" aria-expanded="false">未选</button>' +
      '<section id="popup" role="listbox" hidden><div role="option" aria-disabled="true">红色线</div>' +
      Array.from(
        { length: 55 },
        (_, i) => '<div role="option" data-value="' + i + '">支线 ' + i + '</div>',
      ).join('') +
      '</section><button id="save">派工</button><span role="status" id="receipt"></span><script>' +
      'menu.onclick=()=>{popup.hidden=false;menu.setAttribute("aria-expanded","true")};' +
      'popup.onclick=e=>{window.line=e.target.dataset.value;menu.textContent=e.target.textContent;popup.hidden=true;menu.setAttribute("aria-expanded","false")};' +
      'save.onclick=()=>{window.sent=[window.line];receipt.textContent="已分配 "+menu.textContent}</script>',
  )
  const start = await inspect(page)
  const choice = start.controls[0]!
  expect(choice).toMatchObject({ role: 'choice', label: '装配线', opens: true, expanded: false })
  const expanded = await act(page, start, { action: 'click', control: choice.id })
  expect(expanded.controls[0]).toMatchObject({ expanded: true, matches: 55, nextOption: 30 })
  const found = await inspect(page, { choice: choice.id, option: '支线 51' })
  const set = await act(page, found, { action: 'select', control: choice.id, text: '支线 51' })
  expect(set.readback).toMatchObject({ status: 'matched', value: '支线 51' })
  const save = await inspect(page, { query: '派工' })
  const sent = await act(page, save, { action: 'click', control: save.controls[0]!.id })
  expect(sent.feedback).toBe('已分配 支线 51')
  expect(await page.evaluate('window.sent')).toEqual(['51'])
})
test('hidden, duplicate and replaced controls stay unissued, and normalized values are not reported as matched', async ({
  page,
}) => {
  await page.setContent(
    '<button hidden>撤销</button><input id="bay" aria-label="仓格" oninput="this.value=this.value.toUpperCase()"><select aria-label="片区"><option>岸运</option><option>巷口</option><option>巷口</option></select><button id="save">归位</button><script>window.writes=0;save.onclick=()=>window.writes++</script>',
  )
  const field = await inspect(page)
  const normalized = await act(page, field, { action: 'fill', control: '1', text: 'a7' })
  expect(normalized.readback).toMatchObject({ status: 'different', value: 'A7' })
  expect(
    (
      await dispatch(page, {
        action: 'select',
        before: normalized,
        id: '1',
        control: '2',
        text: '巷口',
      })
    ).state,
  ).toBe('changed')
  const filtered = await inspect(page, { query: '归位' })
  expect(
    (await dispatch(page, { action: 'fill', before: filtered, id: '2', control: '1', text: 'new' }))
      .state,
  ).toBe('changed')
  await page.locator('#save').evaluate((el) => el.replaceWith(el.cloneNode(true)))
  expect(
    (await dispatch(page, { action: 'click', before: filtered, id: '3', control: '3' })).state,
  ).toBe('changed')
  expect(await page.evaluate('window.writes')).toBe(0)
  await page.setContent(
    '<div role="textbox" aria-label="不可操作">未实现</div><input type="password" value="do-not-echo">',
  )
  const handoff = await inspect(page)
  expect(handoff.human).toBe(true)
  expect(JSON.stringify(handoff)).not.toContain('do-not-echo')
  await page.locator('input').evaluate((el) => el.remove())
  expect((await inspect(page)).unsupported).toBe(1)
})
