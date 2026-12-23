import { MessageChannel, type MessagePort, type Worker } from 'node:worker_threads'
import type { ChannelMaterial } from '../channels.ts'
import type { ChannelConnection } from '../../protocol/channels.ts'

// One-shot return ports keep concurrent sends separate. Only the owner of
// the work database can acknowledge an incoming platform event.
export type SocketEvent =
  | { kind: 'status'; state: ChannelConnection['state'] }
  | { kind: 'event'; raw: unknown; reply: MessagePort }
export type SendRequest =
  | { kind: 'upload'; name: string; bytes: Uint8Array }
  | {
      kind: 'send'
      chat: string
      replyTo?: string
      inThread: boolean
      uuid: string
      content: string
      file: boolean
    }
export type ReadRequest = { kind: 'read'; messageId: string; user: string; chat: string; limit: number }
export type WorkerRequest = (SendRequest | ReadRequest) & { reply: MessagePort }
type Answer = { ok: boolean; id?: string; file?: ChannelMaterial }
export function request(
  peer: Worker | MessagePort,
  message: SendRequest | { kind: 'event'; raw: unknown },
) {
  return exchange(peer, message).then((x) => x.id)
}
export function readRequest(peer: Worker, message: ReadRequest, signal: AbortSignal) {
  return exchange(peer, message, signal).then((x) => x.file)
}
function exchange(
  peer: Worker | MessagePort,
  message: SendRequest | ReadRequest | { kind: 'event'; raw: unknown },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const { port1, port2 } = new MessageChannel()
  return new Promise<Answer>((resolve, reject) => {
    port1.once('message', (result: Answer) =>
      result.ok ? resolve(result) : reject(Error('Channel request failed')),
    )
    port1.once('close', () => reject(Error('Channel closed')))
    const timer = setTimeout(() => port1.close(), message.kind === 'event' ? 8000 : 60000)
    const cancel = () => port1.close()
    signal?.addEventListener('abort', cancel, { once: true })
    port1.once('close', () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    })
    try {
      peer.postMessage({ ...message, reply: port2 }, [port2])
    } catch (error) {
      port1.close()
      port2.close()
      reject(error)
    }
  }).finally(() => port1.close())
}
export function respond(port: MessagePort, answer: Answer) {
  try {
    port.postMessage(answer, answer.file ? [answer.file.bytes.buffer as ArrayBuffer] : [])
  } finally {
    port.close()
  }
}
