import { tr } from '../i18n/files.ts'
import type { Client } from '../../src/protocol/client.ts'
import {
  pageSample,
  type PageEntries,
  type PageRequest,
  type PageResponse,
} from '../../src/protocol/page.ts'
import { mountPage, type FrameView } from './page-frame.ts'

// Exercise the same container at two widths. No reader entries, host actions
// or real form submission are involved. A reload gets a new window and DOM.
export async function tryPage(client: Client, request: PageRequest): Promise<PageResponse> {
  const { id, action } = request
  let html: string
  try {
    html = new TextDecoder('utf-8', { fatal: true }).decode(
      await client.download(request.fileId, AbortSignal.timeout(3500)),
    )
  } catch {
    return { id, state: 'unavailable', detail: tr('未能读取试用文件。') }
  }
  async function screen(width: number) {
    let entries: PageEntries = []
    const host = document.createElement('div')
    host.inert = true
    host.style.cssText =
      'pointer-events:none;position:fixed;top:0;left:0;opacity:0;z-index:-1;overflow:hidden;contain:strict;width:' +
      width +
      'px;height:760px'
    document.body.append(host)
    const load = (restored: boolean, previewOnly = false) =>
      new Promise<FrameView>((resolve, reject) => {
        const close = mountPage(
          host,
          html,
          entries,
          {
            save: (values) => {
              entries = values
            },
            error: (reason, observed, sample) => {
              close()
              reject(Object.assign(new Error(width + 'px · ' + reason), { observed, sample }))
            },
            ready: (view) => {
              close()
              resolve(view)
            },
          },
          previewOnly ? undefined : action,
          restored,
        )
      })
    try {
      const page = await load(false)
      // When an action actually saved data, try restoring it without a
      // second model request. A transient success message need not persist.
      // Only an explicitly requested reload is a hard requirement.
      let restored: boolean | undefined
      if (action?.reopen && page.sample && page.sample.step === 1 + (action.next?.length ?? 0)) {
        // For a requested inspection, show the view on a fresh load too.
        // No input is repeated and no expectation is inferred.
        page.sample.onReopen = (await load(true, true)).preview
      }
      if (action && !page.sample && (action.reopen ?? entries.length > 0)) {
        try {
          await load(true)
          restored = true
        } catch (e) {
          if (action.reopen) throw e
          restored = false
        }
      }
      return { ...page, restored, width }
    } finally {
      host.remove()
    }
  }
  try {
    const both = await Promise.all([screen(1000), screen(375)])
    const { labels, preview } = both[0]!
    const shown = both.find((s) => s.sample?.already) ?? both.find((s) => s.sample)
    if (shown?.sample) {
      const { step, already } = shown.sample
      return {
        id,
        state: already ? 'failed' : 'observed',
        sample: shown.sample,
        detail: tr(
          '{0}px · 第 {1} 步{2}{3}',
          shown.width,
          step,
          already ? tr('操作前已满足预期，无法据此确认变化。') : tr('已操作，未指定核对条件。'),
          shown.sample.onReopen !== undefined
            ? tr('已重新打开，以下仅为观察记录。')
            : tr('这一步之后的操作和重开未核对。'),
        ),
      }
    }
    const restored = both.every((s) => s.restored === true)
    const reload = restored
      ? tr('，重开后仍符合预期')
      : both.some((s) => s.restored !== undefined)
        ? tr('。重开时未能在两种宽度下复现此状态')
        : ''
    const steps = action ? [action, ...(action.next ?? [])] : []
    const names = both[0]!.operated
    const controls =
      names?.length === steps.length && names.every((name, i) => both[1]!.operated?.[i] === name)
        ? names
        : undefined
    const evidence = steps
      .map((step, i) =>
        [
          tr(
            '{0}「{1}」',
            step.fill === undefined ? tr('点按') : tr('填写'),
            (controls?.[i] ?? step.target).slice(0, 42),
          ),
          step.expect && tr('看到「{0}」', step.expect.slice(0, 42)),
          step.checked !== undefined && (step.checked ? tr('已勾选') : tr('未勾选')),
        ]
          .filter(Boolean)
          .join(tr('，')),
      )
      .join(' → ')
    return action
      ? {
          id,
          state: 'passed',
          reopened: restored || undefined,
          completed: steps.length,
          controls,
          detail: tr('宽屏和窄屏均已{0}{1}', evidence, reload).slice(0, 480),
        }
      : {
          id,
          state: 'opened',
          detail: tr(
            '宽屏和窄屏都能打开，尚未操作。{0}{1}',
            labels.length ? tr('可见控件有 {0}', labels.join(tr('、')).slice(0, 238)) : '',
            preview ? tr('。初始文字 {0}', preview) : '',
          ).slice(0, 480),
        }
  } catch (e) {
    return {
      id,
      state: 'failed',
      sample: e instanceof Error && 'sample' in e ? pageSample.safeParse(e.sample).data : undefined,
      observed:
        e instanceof Error && 'observed' in e && typeof e.observed === 'string'
          ? e.observed
          : undefined,
      detail: (e instanceof Error ? e.message : tr('无法加载交互页')).slice(0, 480),
    }
  }
}
