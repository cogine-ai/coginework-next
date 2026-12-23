const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron')

// The isolated renderer shares the Web client. Expose only native affordances,
// never the workstation bearer, Node primitives or a generic IPC bridge.
contextBridge.exposeInMainWorld('cogine', {
  platform: process.platform,
  language: (preference?: string) => ipcRenderer.invoke('cw:language', preference),
  selectWindow: () => ipcRenderer.invoke('cw:window-select'),
  operateWindow: (id: string, request: unknown) => ipcRenderer.invoke('cw:window-action', id, request),
  releaseWindow: (id: string) => ipcRenderer.send('cw:window-release', id),
  launcher: () => ipcRenderer.invoke('cw:launcher'),
  folder: () => ipcRenderer.invoke('cw:folder'),
  reveal: (id: string) => ipcRenderer.invoke('cw:reveal', id),
  openWeb: () => ipcRenderer.invoke('cw:web'),
  notify: (title: string, body: string, taskId: string) =>
    ipcRenderer.send('cw:notify', title, body, taskId),
  onOpenTask(fn: (id: string) => void) {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => {
      fn(id)
      ipcRenderer.send('cw:task-received', id)
    }
    ipcRenderer.on('cw:open-task', listener)
    ipcRenderer.send('cw:task-ready')
    return () => ipcRenderer.removeListener('cw:open-task', listener)
  },
  onNewTask(fn: () => void) {
    const listener = () => fn()
    ipcRenderer.on('cw:new', listener)
    return () => ipcRenderer.removeListener('cw:new', listener)
  },
})
