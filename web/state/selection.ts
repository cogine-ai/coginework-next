import { useLayoutEffect, useRef, useState } from 'react'
import { message } from './session.ts'

// Only the last choice in the same picker can update a draft or close the
// picker. The host may still finish capturing an immutable file after abort.
export function useSelection(scope: unknown) {
  const active = useRef<AbortController | undefined>(undefined)
  const [busy, set] = useState(false)
  useLayoutEffect(() => {
    set(false)
    return () => active.current?.abort()
  }, [scope])
  function cancel() {
    active.current?.abort()
    set(false)
  }
  async function choose<T>(
    read: (signal: AbortSignal) => Promise<T>,
    apply: (value: T) => void,
    warn: (text: string) => void,
  ) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    set(true)
    warn('')
    try {
      const value = await read(signal)
      if (!signal.aborted) apply(value)
    } catch (error) {
      if (!signal.aborted) warn(message(error))
    } finally {
      if (!signal.aborted) {
        active.current = undefined
        set(false)
      }
    }
  }
  return { busy, cancel, choose }
}
