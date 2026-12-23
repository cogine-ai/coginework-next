import { useSyncExternalStore } from 'react'
import {
  languageFor,
  languagePreference,
  type Language,
  type LanguagePreference,
  type LanguageState,
  type Translations,
} from '../../src/protocol/language.ts'

const key = 'cw.language'
const listeners = new Set<() => void>()
// The application initializes this before rendering. Non-UI consumers of shared
// view helpers (including import and notification tests) keep the source text.
let current: LanguageState = { preference: 'auto', language: 'zh-CN' }
export const language = () => current.language
export function translation<T>(view: { translations?: Translations<T> }) {
  return view.translations?.[language()]
}
const snapshot = () => current
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, snapshot)
}

function saved() {
  try {
    return languagePreference(localStorage.getItem(key))
  } catch {
    return 'auto'
  }
}

function apply(next: LanguageState) {
  document.documentElement.lang = next.language
  if (next.language === current.language && next.preference === current.preference) return
  current = next
  for (const listener of listeners) listener()
}

// Office runs in its own document. The parent sends its resolved language over
// the editor's existing port, including when the desktop host changes ports.
export function setEditorLanguage(language: Language) {
  apply({ preference: language, language })
}

function browserState(preference: LanguagePreference): LanguageState {
  return {
    preference,
    language: languageFor(preference, navigator.language || navigator.languages?.[0]),
  }
}

export function setLanguage(value: string) {
  const preference = languagePreference(value)
  if (window.cogine?.language) {
    void window.cogine.language(preference).then(apply, () => apply(browserState(preference)))
    return
  }
  try {
    if (preference === 'auto') localStorage.removeItem(key)
    else localStorage.setItem(key, preference)
  } catch {
    // Storage can be disabled in a private window. Keep the in-memory choice.
  }
  apply(browserState(preference))
}

export async function startLanguage() {
  const native = window.cogine?.language
  if (native) {
    const refresh = async () => {
      const state = await native().catch(() => browserState(saved()))
      apply(state)
    }
    await refresh()
    window.addEventListener('languagechange', refresh)
    window.addEventListener('focus', refresh)
    return
  }
  apply(browserState(saved()))
  window.addEventListener('languagechange', () => {
    if (current.preference === 'auto') apply(browserState('auto'))
  })
  window.addEventListener('storage', (event) => {
    if (event.key === key || event.key === null) apply(browserState(saved()))
  })
}
