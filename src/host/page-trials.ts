import { key } from './store.ts'
import { check } from './errors.ts'
import type { PageAction, PageRequest, PageResponse } from '../protocol/page.ts'

type Screen = { taskId: string; reader: string; send: (request: PageRequest) => boolean }
type Awaiting = { screen: Screen; accept: (result: PageResponse) => void }

// Only a screen that is already viewing this task can receive a test.
// A headless run returns immediately. Tests use private scratch storage.
export class PageTrials {
  private screens = new Set<Screen>()
  private pending = new Map<string, Awaiting>()
  watch(screen: Screen) {
    this.screens.add(screen)
    return () => {
      this.screens.delete(screen)
      for (const [id, trial] of this.pending)
        if (trial.screen === screen)
          trial.accept({ id, state: 'unavailable', detail: '工作台已离开这项任务，未完成试用。' })
    }
  }
  complete(reader: string, value: PageResponse) {
    const trial = this.pending.get(value.id)
    check(trial && trial.screen.reader === reader, 'expired', '试用已结束。')
    trial.accept(value)
  }
  async run(
    taskId: string,
    fileId: string,
    signal: AbortSignal | undefined,
    action?: PageAction,
    reader?: string,
  ): Promise<PageResponse> {
    const id = key()
    const unavailable: PageResponse = {
      id,
      state: 'unavailable',
      detail: '当前没有正在查看这项任务的工作台。',
    }
    const screen = [...this.screens].findLast(
      (s) => s.taskId === taskId && (!reader || s.reader === reader),
    )
    if (!screen || signal?.aborted) return unavailable
    return new Promise((resolve) => {
      const cancel = () => accept({ ...unavailable, detail: '工作台未及时响应，成品已保存。' })
      const timer = setTimeout(cancel, 5500)
      const accept = (result: PageResponse) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        this.pending.delete(id)
        resolve(result)
      }
      this.pending.set(id, { screen, accept })
      signal?.addEventListener('abort', cancel, { once: true })
      try {
        if (!screen.send({ id, fileId, action })) accept(unavailable)
      } catch {
        accept(unavailable)
      }
    })
  }
}
