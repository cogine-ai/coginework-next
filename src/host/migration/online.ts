import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { IncomingMessage } from 'node:http'
import { z } from 'zod'
import type { ImportPreview } from '../../protocol/import.ts'
import { digest, stable, type Store } from '../store.ts'
import { check, WorkError } from '../errors.ts'
import { prepareCopy } from './import.ts'
import { unpackArchive } from './archive.ts'

const label = z.string().trim().min(1).max(128)
const limit = 512 * 1024 * 1024
const active = new WeakSet<Store>()
type Report = ReturnType<ReturnType<typeof prepareCopy>>
function summary(report: Report, ticket: string): ImportPreview {
  const { notices, mapping, ...result } = report
  const available = mapping.filter((r) => r.action !== 'conflict')
  const task =
    available.find((r) => r.kind === 'task' && ['insert', 'link'].includes(r.action)) ??
    available.find((r) => r.kind === 'task')
  const first = mapping.find((r) => r.kind === 'agent' && (!task || r.agent === task.agent))
  return {
    ...result,
    ticket,
    notices: notices.slice(0, 60),
    noticeCount: notices.length,
    firstTask: task?.id,
    firstAgent: first?.id,
  }
}

// The browser resends its selected File at confirmation. No uploaded archive,
// reusable ticket registry or open database transaction remains between calls.
export async function importUpload(
  db: Store,
  req: IncomingMessage,
  q: URLSearchParams,
  authorize: () => void,
) {
  const options = {
    source: label.parse(q.get('source')),
    space: label.parse(q.get('space')),
    withMemory: q.get('memory') === '1',
  }
  const ticket = q.has('ticket')
    ? z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(q.get('ticket'))
    : undefined
  check(
    Number(req.headers['content-length'] ?? 0) <= limit,
    'too_large',
    '网页导入限 512 MB，请通过 CLI 在本机导入。',
    413,
  )
  check(!active.has(db), 'busy', '另一份备份正在读取，请稍后再试。', 429)
  active.add(db)
  let tmp: string | undefined
  try {
    tmp = await mkdtemp(join(tmpdir(), 'cw-stage-'))
    const path = join(tmp, 'backup.zip')
    const hash = createHash('sha256')
    let received = 0
    await pipeline(
      req,
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          received += chunk.length
          if (received > limit) return done(new WorkError('too_large', '网页导入限 512 MB。', 413))
          hash.update(chunk)
          done(null, chunk)
        },
      }),
      createWriteStream(path, { mode: 0o600, flags: 'wx' }),
    )
    const fingerprint = digest(stable([db.identity, options, hash.digest('hex')]))
    authorize()
    const known = ticket && db.get('importReceipts', ticket)
    if (known) {
      check(known.fingerprint === fingerprint, 'wrong_file', '请重新预览这份备份。')
      return known.result
    }
    await unpackArchive(path, tmp, options.withMemory)
    await rm(path, { force: true, maxRetries: 3 })
    authorize()
    const merge = prepareCopy({ ...options, from: tmp, root: db.root })
    const before = merge(db.sql)
    const expected = digest(stable([fingerprint, before]))
    if (!ticket) return summary(before, expected)
    check(expected === ticket, 'changed_copy', '副本、来源或目标空间已有变动，请重新预览。')
    return db.write(() => {
      const result = summary(merge(db.sql, db), ticket)
      db.put('importReceipts', { id: ticket, fingerprint, result })
      return result
    })
  } finally {
    active.delete(db)
    if (tmp) await rm(tmp, { recursive: true, force: true, maxRetries: 3 })
  }
}
