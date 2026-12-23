export class WorkError extends Error {
  readonly status: number
  readonly code: string
  constructor(code: string, message: string, status = 409) {
    super(message)
    this.code = code
    this.status = status
  }
}
export function check(ok: unknown, code: string, message: string, status?: number): asserts ok {
  if (!ok) throw new WorkError(code, message, status)
}
