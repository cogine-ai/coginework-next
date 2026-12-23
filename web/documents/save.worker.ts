import { Client } from '../../src/protocol/client.ts'
import type { PageAddress } from '../../src/protocol/page.ts'
import { writeProgress } from './page-writer.ts'

// The page receives a data-only port. The host address and revision always
// come from the trusted reader. A click need not wait for another UI frame.
self.onmessage = ({ data, ports }: MessageEvent<{ address: PageAddress; revision: number }>) => {
  const write = writeProgress(new Client(), data.address, data.revision, (value) =>
    self.postMessage(value),
  )
  ports[0]!.onmessage = (event) => void write(event.data)
}
