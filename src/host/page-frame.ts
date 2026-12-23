import type { ServerResponse } from 'node:http'
import type { PageAction, PageEntries, PageSample } from '../protocol/page.ts'
import { maxProgressBytes } from '../protocol/page.ts'

// This bootstrap runs in a sandboxed, opaque origin. No imported helpers,
// application DOM, network API or application storage are passed to the page.
// It offers one private port to its parent before any document code executes.
function boot(limit: number) {
  if (parent === window) return
  const pair = new MessageChannel()
  const port = pair.port1
  const send = port.postMessage.bind(port)
  const delay = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
  const bytes = new TextEncoder()
  let writer: MessagePort | undefined
  function memory(initial: PageEntries, persistent: boolean) {
    const items = new Map<string, string>(initial)
    let queued = false
    function change(update: () => void) {
      const old = [...items]
      update()
      if (items.size > 512 || bytes.encode(JSON.stringify([...items])).length > limit) {
        items.clear()
        for (const [k, v] of old) items.set(k, v)
        if (persistent) send({ type: 'quota' })
        throw new DOMException('页面进度较大，无法保存', 'QuotaExceededError')
      }
      if (!persistent || queued) return
      queued = true
      queueMicrotask(() => {
        queued = false
        if (writer) writer.postMessage([...items])
        else send({ type: 'change', entries: [...items] })
      })
    }
    const api = {
      key: (i: number) => [...items.keys()][i] ?? null,
      getItem: (k: string) => items.get(String(k)) ?? null,
      setItem(k: string, v: string) {
        k = String(k)
        v = String(v)
        if (k.length > 1024) throw new DOMException('键名过长', 'QuotaExceededError')
        if (items.get(k) !== v) change(() => items.set(k, v))
      },
      removeItem(k: string) {
        if (items.has(String(k))) change(() => items.delete(String(k)))
      },
      clear() {
        if (items.size) change(() => items.clear())
      },
      get length() {
        return items.size
      },
    }
    return new Proxy(api, {
      get: (o, k) => (typeof k !== 'string' || Object.hasOwn(o, k) ? Reflect.get(o, k) : items.get(k)),
      set: (_, k, v) => {
        api.setItem(String(k), String(v))
        return true
      },
      has: (o, k) => Reflect.has(o, k) || items.has(String(k)),
      deleteProperty: (_, k) => {
        api.removeItem(String(k))
        return true
      },
      ownKeys: () => [...items.keys()],
      getOwnPropertyDescriptor: (_, k) =>
        items.has(String(k))
          ? { configurable: true, enumerable: true, writable: true, value: items.get(String(k)) }
          : undefined,
    })
  }
  port.onmessage = ({
    data,
    ports,
  }: MessageEvent<{ html: string; entries: PageEntries; action?: PageAction; restored: boolean }>) => {
    writer = ports[0]
    port.onmessage = null
    const { html, entries, action: probe, restored } = data
    let failure = ''
    const fail = (why: string, observed?: string, sample?: PageSample) => {
      if (!failure) {
        failure = why.slice(0, 240)
        send({ type: 'error', reason: failure, observed, sample })
      }
    }
    try {
      document.open()
      Object.defineProperty(window, 'localStorage', { value: memory(entries, true) })
      Object.defineProperty(window, 'sessionStorage', { value: memory([], false) })
      // Native dialogs are disabled in the embedded page. Never silently
      // approve a destructive choice or present a no-op as a successful click.
      const dialog = () => fail('工作台内不能使用系统弹窗。请在页面里显示提示、提问或确认操作。')
      window.alert = dialog
      window.confirm = () => {
        dialog()
        return false
      }
      window.prompt = () => {
        dialog()
        return null
      }
      window.addEventListener('error', (e) =>
        fail(
          !e.message || e.message === 'Script error.'
            ? '页面脚本运行失败，浏览器未提供错误详情。'
            : e.message,
        ),
      )
      window.addEventListener('unhandledrejection', (e) => fail(String(e.reason ?? '脚本异步执行失败')))
      document.addEventListener('securitypolicyviolation', (e) => {
        if (e.effectiveDirective === 'script-src-elem' || e.effectiveDirective === 'connect-src')
          fail('此页请求了外部脚本或数据，单文件模式无法加载。')
      })
      const fields =
        'input:not([type=hidden]),button,select,textarea,[role=button],[role=checkbox],summary,[contenteditable=true]'
      const visible = (e: Element) =>
        e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
      const rendered = (s: string) => s.replace(/\s+/gu, ' ').trim()
      const label = (e: HTMLElement) =>
        (
          e.getAttribute('aria-label') ||
          e.innerText ||
          (e as HTMLInputElement).labels?.[0]?.innerText ||
          e.getAttribute('placeholder') ||
          (e.id ? '#' + e.id : e.tagName.toLowerCase())
        )
          .trim()
          .slice(0, 100)
      const controls = () => Array.from(document.querySelectorAll<HTMLElement>(fields)).filter(visible)
      const find = (target: string) => {
        const list = controls()
        const name = rendered(target)
        if (!name) return []
        const exact = list.filter((c) => rendered(label(c)) === name)
        if (exact.length) return exact
        // A label and its changing badge can be siblings inside one button.
        // Match a whole visible label, never a substring of two actions.
        const nested = list.filter((control) =>
          Array.from(control.children).some(
            (child) =>
              child instanceof HTMLElement && visible(child) && rendered(child.innerText) === name,
          ),
        )
        if (nested.length) return nested
        // A bare, exact id is common in a model's own markup. Keep
        // authored selectors and control labels ahead of this fallback.
        try {
          const selected = Array.from(document.querySelectorAll<HTMLElement>(target)).filter(visible)
          if (selected.length) return selected
        } catch {
          return []
        }
        return list.filter((c) => c.id === target)
      }
      // A visual line can span several flex items. Browsers put tabs or
      // line breaks in innerText for these. Preserve word and number boundaries.
      const visibleText = () => rendered(document.body?.innerText ?? '')
      // Keep a change in view even if it comes after a long, static heading.
      const sample = (before: string, step: number, already: boolean) => {
        const after = visibleText()
        let first = 0
        if (before !== after) while (first < before.length && before[first] === after[first]) first++
        const start = Math.max(0, first - 65)
        const excerpt = (text: string) =>
          text.slice(Math.min(start, Math.max(0, text.length - 160))).slice(0, 160)
        return { step, before: excerpt(before), after: excerpt(after), already: already || undefined }
      }
      const containsText = (wanted: string) => {
        const text = visibleText()
        const part = rendered(wanted)
        if (!part) return false
        const digit = (c: string | undefined) => !!c && /\p{Nd}/u.test(c)
        const joined = (i: number, step: number) =>
          digit(text[i]) || (/[.,．]/.test(text[i] ?? '') && digit(text[i + step]))
        let start = text.indexOf(part)
        while (start >= 0) {
          if (
            !(digit(part[0]) && joined(start - 1, -1)) &&
            !(digit(part.at(-1)) && joined(start + part.length, 1))
          )
            return true
          start = text.indexOf(part, start + 1)
        }
        return false
      }
      const match = (a: PageAction) => {
        if (a.expect && !containsText(a.expect)) return false
        if (a.checked !== undefined) {
          const list = find(a.target)
          const el = list[0]
          if (list.length !== 1 || !el) return false
          const input = el instanceof HTMLLabelElement ? el.control : el
          const state =
            input instanceof HTMLInputElement ? input.checked : input?.getAttribute('aria-checked')
          if (String(a.checked) !== String(state)) return false
        }
        return true
      }
      const run = async () => {
        await delay(45)
        if (failure) return
        const labels = controls().slice(0, 10).map(label)
        if (!probe) {
          if (
            !document.body?.innerText.trim() &&
            !labels.length &&
            !document.querySelector('svg,img,canvas,video')
          )
            return fail('页面没有显示内容')
          return send({ type: 'ready', labels, preview: visibleText().slice(0, 160) })
        }
        // Subsequent steps must act on this same page. Restoration only
        // observes the final state, without repeating any input.
        const steps = [probe, ...(probe.next ?? [])]
        const operated: string[] = []
        for (const [index, action] of steps.entries()) {
          if (restored && index !== steps.length - 1) continue
          const problem = (why: string, observed?: string, view?: PageSample) =>
            fail(
              (steps.length > 1
                ? '第 ' + (index + 1) + ' 步「' + action.target.slice(0, 50) + '」· '
                : '') + why,
              observed,
              view,
            )
          const before = restored ? '' : visibleText()
          const unstated = !action.expect && action.checked === undefined
          const already = !restored && !unstated && match(action)
          if (!restored) {
            const matches = find(action.target)
            const el = matches[0]
            if (matches.length !== 1 || !el)
              return problem(
                matches.length
                  ? '匹配多个控件，请指定唯一目标。'
                  : '找不到可见控件。可选 ' + controls().slice(0, 10).map(label).join('、'),
              )
            if (el.matches(':disabled,[aria-disabled=true]')) return problem('控件当前不可用')
            operated.push(rendered(label(el)))
            if (action.fill !== undefined) {
              if (!(
                el instanceof HTMLInputElement ||
                el instanceof HTMLTextAreaElement ||
                el instanceof HTMLSelectElement
              ))
                return problem('目标不是可填写的控件。')
              el.value = action.fill
              el.dispatchEvent(new Event('input', { bubbles: true }))
              el.dispatchEvent(new Event('change', { bubbles: true }))
            } else el.click()
          }
          // Background frames are throttled aggressively by WebKit. Observe
          // changes directly; repeated short timers can take several seconds.
          // If the result was already visible, a click by itself cannot
          // substantiate it. Observe one change and stop before later steps.
          const inspect = !restored && (already || unstated)
          const ready = () => (inspect ? visibleText() !== before : match(action))
          if (!ready())
            await new Promise<void>((resolve) => {
              const observer = new MutationObserver(() => {
                if (ready()) done()
              })
              const timeout = setTimeout(done, 800)
              function done() {
                clearTimeout(timeout)
                observer.disconnect()
                resolve()
              }
              observer.observe(document, {
                subtree: true,
                childList: true,
                characterData: true,
                attributes: true,
              })
            })
          await delay(40)
          if (failure) return
          // Explicit failures use the error channel even with a browser
          // bundle that predates samples and would otherwise report success.
          if (already)
            return problem(
              '操作前已满足预期，无法据此确认变化。',
              undefined,
              sample(before, index + 1, true),
            )
          if (inspect) return send({ type: 'ready', labels, sample: sample(before, index + 1, false) })
          if (!match(action)) {
            if (restored) return problem('重开后没有保留预期结果。', visibleText().slice(0, 160))
            const view = sample(before, index + 1, false)
            return problem('操作后没有出现预期结果。', view.after, view)
          }
        }
        send({ type: 'ready', labels, operated })
      }
      window.addEventListener('load', () => void run().catch((e) => fail(String(e))), { once: true })
      document.addEventListener(
        'click',
        (e) => {
          if (e.target instanceof Element && e.target.closest('a[href]:not([href^="#"])'))
            e.preventDefault()
        },
        true,
      )
      document.addEventListener('submit', (e) => e.preventDefault(), true)
      document.write(html)
      document.close()
    } catch (error) {
      fail(String(error))
    }
  }
  parent.postMessage({ kind: 'cw-page-ready' }, '*', [pair.port2])
}

export function servePageFrame(res: ServerResponse, head: boolean) {
  res.setHeader('content-type', 'text/html; charset=utf-8')
  res.setHeader(
    'content-security-policy',
    [
      "default-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'self'",
      'sandbox allow-scripts',
      "script-src 'unsafe-inline'",
      "style-src 'unsafe-inline'",
      'img-src data: blob:',
      'font-src data:',
      'media-src data: blob:',
      "form-action 'none'",
      "worker-src 'none'",
      "connect-src 'none'",
    ].join('; '),
  )
  res.end(
    head
      ? undefined
      : '<!doctype html><meta charset="utf-8"><script>(' +
          boot.toString() +
          ')(' +
          maxProgressBytes +
          ')</script>',
  )
}
