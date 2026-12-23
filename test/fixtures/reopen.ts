import { startHost } from '../../src/host/server.ts'
const [, , root, base, model] = process.argv
const host = await startHost({
  root: root!,
  port: 0,
  remote: { address: 'http://127.0.0.1:0', port: 0 },
  modelEnv: { CW_OLLAMA: '0', CW_MODEL: model, CW_BASE_URL: base, CW_PROVIDERS: '' },
})
process.on('disconnect', () => void host.close())
process.send!({ url: host.url, remote: host.connectUrl })
