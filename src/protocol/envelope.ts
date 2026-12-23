import type { Action, Command, Address } from './commands.ts'
export type { Action, Command, Address } from './commands.ts'
export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
    x.toString(16).padStart(2, '0'),
  ).join('')
}
export function envelope(address: Address, action: Action, commandId: string = randomId()): Command {
  return { spaceId: address.spaceId, generation: address.generation, commandId, action }
}
