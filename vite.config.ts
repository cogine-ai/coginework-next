import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import { thirdPartyNotices } from './scripts/notices.ts'
import { browserArchive } from './scripts/browser.ts'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: 'web',
  plugins: [react(), browserArchive(), thirdPartyNotices()],
  worker: { format: 'es' },
  build: {
    rolldownOptions: {
      input: {
        main: resolve('web/index.html'),
        office: resolve('web/office.html'),
        receive: resolve('web/sharing/receive.ts'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'receive' ? 'share-worker.js' : 'assets/[name]-[hash].js',
      },
    },
    outDir: '../dist/web',
    emptyOutDir: true,
    target: 'es2022',
    // The production build measures the actual static representations once.
    reportCompressedSize: false,
  },
})
