import { formatMessage } from '../../src/protocol/language.ts'
import { language } from './language.ts'
import { common, type CommonMessage } from './common.ts'

type Value = string | number | undefined | null
type Slots<S extends string> = S extends `${string}{${number}}${infer Tail}`
  ? [Value, ...Slots<Tail>]
  : []

// Catalogues follow the feature bundles. Source text is also the type-checked
// key. Only explicitly marked UI copy is translated, never arbitrary content.
export function translator<const M extends Record<string, string>>(messages: M) {
  type Key = CommonMessage | (keyof M & string)
  const shared: Record<string, string> = common
  return function translate<K extends Key>(key: K, ...values: Slots<K>): string {
    const text =
      language() === 'en' ? (Object.hasOwn(messages, key) ? messages[key]! : shared[key]!) : key
    return formatMessage(text, values)
  }
}
