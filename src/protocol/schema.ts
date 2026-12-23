import { z } from 'zod'

// Set this before constructing any browser-side schemas, including shared lazy chunks.
if (typeof window !== 'undefined') z.config({ jitless: true })
export { z }
