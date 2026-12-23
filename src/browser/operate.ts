import type { WindowRequest, WindowResult, WindowSearch, WindowSnapshot } from '../protocol/window.ts'

// Chrome and the temporary document window serialize this function alone.
// The model receives bounded observations. Identity and complete bindings stay
// local, including controls and menu entries outside the requested page.
export async function operate(request: WindowRequest, origin: string): Promise<WindowResult> {
  if (location.origin !== origin) return { state: 'closed' }
  if (request.action === 'focus')
    return { state: 'ok', snapshot: { document: 'pause', title: '', body: '', controls: [] } }
  const sensitive =
    'input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"],input[type=file]'
  const disabled = ':disabled,[aria-disabled="true"],[readonly],[aria-readonly="true"]'
  const interactive =
    'button,a[href],input,textarea,select,[role="button"],[role="tab"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="listbox"],[role="textbox"],[contenteditable]:not([contenteditable="false"])'
  const visible = (el: Element) => {
    const style = getComputedStyle(el)
    return (
      !!el.getClientRects().length &&
      style.visibility !== 'hidden' &&
      style.display !== 'none' &&
      style.opacity !== '0' &&
      !el.closest('[hidden],[inert],[aria-hidden="true"]')
    )
  }
  const clean = (s: string | undefined | null, max = 180) =>
    (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
  const text = (el: HTMLElement) => el.innerText ?? el.textContent ?? ''
  function linked(el: HTMLElement, attr: string) {
    return (el.getAttribute(attr) ?? '')
      .trim()
      .split(/\s+/)
      .flatMap((id) => {
        const node = document.getElementById(id)
        return node ? [node] : []
      })
  }
  const labelText = (el: HTMLElement) => {
    const clone = el.cloneNode(true) as HTMLElement
    for (const child of clone.querySelectorAll(
      'script,style,select,textarea,input,[role="listbox"],[role="option"],[contenteditable]',
    ))
      child.remove()
    return clone.textContent ?? ''
  }
  const named = (el: HTMLElement) =>
    clean(linked(el, 'aria-labelledby').map(labelText).join(' ')) ||
    clean(el.getAttribute('aria-label')) ||
    clean(
      'labels' in el
        ? Array.from((el as HTMLInputElement).labels ?? [])
            .map(labelText)
            .join(' ')
        : '',
    )
  const optionsFor = (el: HTMLElement) => {
    if (el instanceof HTMLSelectElement)
      return Array.from(el.options).filter(
        (o) => !o.matches(':disabled,[hidden]') && !o.closest('optgroup[disabled],optgroup[hidden]'),
      )
    const parent = el.matches('[role=listbox]')
      ? el
      : (linked(el, 'aria-controls')[0] ??
        linked(el, 'aria-owns')[0] ??
        el.querySelector<HTMLElement>('[role=listbox]') ??
        (el.nextElementSibling?.matches('[role=listbox]') ? el.nextElementSibling : undefined))
    if (!parent || !visible(parent)) return []
    return Array.from(parent.querySelectorAll<HTMLElement>('[role="option"]')).filter(
      (o) => visible(o) && !o.closest('[aria-disabled="true"],[disabled]'),
    )
  }
  const optionLabel = (el: HTMLElement) =>
    el instanceof HTMLOptionElement ? clean(el.label, 500) : named(el) || clean(text(el), 500)
  const editable = (el: HTMLElement) =>
    el.isContentEditable ||
    el.matches('[contenteditable="true"],[contenteditable=""],[contenteditable="plaintext-only"]')
  const entry = (el: HTMLElement) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
  const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase()
  type Control = WindowSnapshot['controls'][number]
  type Target = { el: HTMLElement; row: Control; options: HTMLElement[]; value?: string }
  function observe(el: HTMLElement, id: string): Target | undefined {
    const select = el instanceof HTMLSelectElement
    const combo = !select && el.matches('[role=combobox]')
    const list = !select && el.matches('[role=listbox]')
    const choice = select || combo || list
    const input = entry(el) && !el.matches('[type=button],[type=submit],[type=reset],[type=image]')
    const toggle = el.matches('[type=checkbox],[type=radio],[role=checkbox],[role=radio],[role=switch]')
    const field = !toggle && (input || editable(el))
    const role = choice
      ? 'choice'
      : toggle
        ? 'toggle'
        : field
          ? 'field'
          : el instanceof HTMLAnchorElement
            ? 'link'
            : 'button'
    if (el.matches('[role=textbox]') && !field) return
    const label =
      named(el) ||
      clean(el.getAttribute('placeholder') || el.getAttribute('aria-placeholder')) ||
      (!field && !choice ? clean(text(el)) : '') ||
      clean(el.title || el.getAttribute('name')) ||
      (role === 'button' && entry(el) ? clean(el.value) : '') ||
      (combo ? clean(labelText(el)) : '')
    if (!label) return
    const options = choice ? optionsFor(el) : []
    const selected = options.find((o) => o.getAttribute('aria-selected') === 'true')
    const value = select
      ? (el.selectedOptions[0]?.label ?? '')
      : toggle
        ? el instanceof HTMLInputElement
          ? String(el.checked)
          : (el.getAttribute('aria-checked') ?? '')
        : entry(el) && field
          ? el.value
          : editable(el)
            ? text(el)
            : choice
              ? (el.getAttribute('aria-valuetext') ??
                (selected ? optionLabel(selected) : clean(labelText(el), 500)))
              : undefined
    const row: Control = { id, role, label }
    if (value !== undefined) row.value = value.slice(0, 500)
    if (combo) {
      row.opens = true
      row.expanded = el.getAttribute('aria-expanded') === 'true' || options.length > 0
      if (field) row.editable = true
    }
    return { el, row, options, value }
  }
  function read(view: WindowSearch = {}) {
    const targets: Target[] = []
    const page: WindowSnapshot = {
      document: String(performance.timeOrigin),
      title: clean(document.title, 160),
      body: '',
      controls: [],
    }
    if ([...document.querySelectorAll(sensitive)].some(visible)) {
      page.human = true
      return { page, targets }
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let n: Node | null
    while ((n = walker.nextNode())) {
      if (page.body.length >= 8000) {
        page.clipped = true
        break
      }
      const el = n.parentElement
      if (
        !el ||
        el.closest('script,style,noscript,textarea,select,[role=option],[contenteditable]') ||
        !visible(el)
      )
        continue
      const value = clean(n.nodeValue, 900)
      if (value) page.body += value + '\n'
    }
    page.body = page.body.slice(0, 8000).trim()
    const status = Array.from(
      document.querySelectorAll<HTMLElement>(
        'output,[role=status],[role=alert],[aria-live]:not([aria-live=off])',
      ),
    )
      .filter(visible)
      .map(text)
    if (status.length) page.feedback = clean(status.join(' · '), 1000)
    const menus = new Set<Element>()
    for (const combo of document.querySelectorAll<HTMLElement>('[role=combobox]')) {
      for (const node of [...linked(combo, 'aria-controls'), ...linked(combo, 'aria-owns')])
        menus.add(node)
    }
    let unsupported = 0
    for (const el of document.querySelectorAll<HTMLElement>(interactive)) {
      if (
        !visible(el) ||
        el.matches(disabled + ',' + sensitive) ||
        menus.has(el) ||
        el.closest('[role=option]') ||
        el.parentElement?.closest('[contenteditable]:not([contenteditable="false"]),[role=combobox]')
      )
        continue
      const target = observe(el, String(targets.length + 1))
      if (target) targets.push(target)
      else unsupported++
    }
    if (unsupported) page.unsupported = unsupported
    if (Object.values(view).some((v) => v !== undefined && v !== '')) page.view = view
    const query = normalize(view.query ?? '')
    const option = normalize(view.option ?? '')
    const matched = targets.filter(
      ({ row, options }) =>
        (!view.choice || row.id === view.choice) &&
        (!query || normalize(row.label).includes(query)) &&
        (!option || view.choice || options.some((o) => normalize(optionLabel(o)).includes(option))),
    )
    const offset = view.offset ?? 0
    let budget = 14000
    for (const { row, options } of matched.slice(offset, offset + 80)) {
      if (page.controls.length && budget <= 0) break
      const shown = { ...row }
      if (row.role === 'choice') {
        const matches = options.map(optionLabel).filter((o) => o && normalize(o).includes(option))
        const start = view.optionOffset ?? 0
        shown.options = matches.slice(start, start + 30).map((o) => o.slice(0, 120))
        shown.matches = matches.length
        if (start + shown.options.length < matches.length)
          shown.nextOption = start + shown.options.length
      }
      page.controls.push(shown)
      budget -= JSON.stringify(shown).length
    }
    page.matches = matched.length
    if (offset + page.controls.length < matched.length) page.next = offset + page.controls.length
    type Observation = { nodes: HTMLElement[]; bindings: string; id: string }
    const world = globalThis as typeof globalThis & { __cwObserved?: Observation }
    const old = world.__cwObserved
    const nodes = targets.flatMap((t) => [t.el, ...t.options])
    const bindings = JSON.stringify([
      location.protocol === 'data:' ? null : location.href,
      targets.map(({ el, row, value, options }) => [
        el.tagName,
        el.id,
        el.getAttribute('type'),
        el.getAttribute('name'),
        el.getAttribute('formaction'),
        el.getAttribute('aria-controls'),
        el instanceof HTMLAnchorElement ? el.href : null,
        'form' in el ? (el as HTMLInputElement).form?.action : null,
        row,
        value,
        options.map((o) => [
          o.id,
          o.getAttribute('value'),
          o.getAttribute('data-value'),
          optionLabel(o),
          o.getAttribute('aria-selected'),
        ]),
      ]),
    ])
    if (
      !old ||
      old.bindings !== bindings ||
      old.nodes.length !== nodes.length ||
      nodes.some((node, i) => old.nodes[i] !== node)
    ) {
      world.__cwObserved = { nodes, bindings, id: crypto.getRandomValues(new Uint32Array(4)).join('-') }
    }
    page.document = world.__cwObserved!.id
    return { page, targets }
  }
  if (request.action === 'inspect') {
    const { id: _, action: __, ...view } = request
    return { state: 'ok', snapshot: read(view).page }
  }
  const view = request.before?.view
  const { page, targets } = read(view)
  const target = targets.find((t) => t.row.id === request.control)
  const control = page.controls.find((c) => c.id === request.control)
  const fingerprint = (s: WindowSnapshot) =>
    JSON.stringify([
      s.document,
      s.title,
      s.human,
      s.body,
      s.feedback,
      s.controls.map((c) => [
        c.id,
        c.role,
        c.label,
        c.value,
        c.options,
        c.editable,
        c.opens,
        c.expanded,
      ]),
    ])
  if (
    !request.before ||
    page.human ||
    !target ||
    !control ||
    fingerprint(page) !== fingerprint(request.before)
  )
    return { state: 'changed', snapshot: page }
  const { el, options } = target
  const refuse: WindowResult = { state: 'changed', snapshot: page }
  if (request.action === 'click') {
    if (!control.opens && !['button', 'link', 'toggle'].includes(control.role)) return refuse
    el.click()
  } else {
    if (request.text === undefined) return refuse
    let events = true
    if (request.action === 'fill' && (control.role === 'field' || control.editable)) {
      el.focus()
      const init = {
        bubbles: true,
        cancelable: true,
        inputType: 'insertReplacementText',
        data: request.text,
      }
      if (!el.dispatchEvent(new InputEvent('beforeinput', init)))
        return { state: 'changed', snapshot: read(view).page }
      if (!el.isConnected || !visible(el) || el.matches(disabled + ',' + sensitive)) return refuse
      if (entry(el)) {
        // Use the native setter so controlled inputs observe a real change.
        const proto =
          el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, request.text)
      } else if (editable(el)) el.textContent = request.text
      else return refuse
      el.dispatchEvent(new InputEvent('input', { ...init, cancelable: false }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      events = false
    } else if (request.action === 'select' && control.role === 'choice') {
      const chosen = options.filter((o) => optionLabel(o) === request.text)
      if (chosen.length !== 1 || !control.options?.includes(request.text)) return refuse
      if (el instanceof HTMLSelectElement) el.selectedIndex = (chosen[0] as HTMLOptionElement).index
      else {
        chosen[0]!.click()
        events = false
      }
    } else return refuse
    if (events) {
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 180))
  if (origin !== location.origin) return { state: 'uncertain' }
  const after = read(view)
  if (!after.page.human) {
    const actual = after.targets.find((t) => t.el === el && t.row.label === control.label)
    const value = actual?.value
    const status =
      request.action === 'click'
        ? 'observed'
        : value === undefined
          ? 'unknown'
          : value.replace(/\r\n?/g, '\n') === request.text!.replace(/\r\n?/g, '\n')
            ? 'matched'
            : 'different'
    after.page.readback = {
      control: control.id,
      label: control.label,
      status,
      value: value?.slice(0, 500),
    }
  }
  return { state: 'ok', snapshot: after.page }
}
