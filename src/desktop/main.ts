import { tr, useMenuLanguage } from './messages.ts'
import { languagePreference, languageFor, type LanguagePreference } from '../protocol/language.ts'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  Notification,
  shell,
  screen,
  type MenuItemConstructorOptions,
  type WebContents,
  type Rectangle,
} from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { DesktopLaunch } from '../protocol/desktop.ts'
import { fileURLToPath } from 'node:url'
import { registerCompanion } from './companion.ts'
import { backend, type Backend } from './backend.ts'
import { dataRoot, loadEndpoint } from '../host/endpoint.ts'
import { Client } from '../protocol/client.ts'

const root = dataRoot()
const mac = process.platform === 'darwin'
const profile = join(root, 'desktop')
mkdirSync(profile, { recursive: true, mode: 0o700 })
app.setName('CogineWork Next')
app.setPath('userData', profile)
app.setAppUserModelId('ai.cogine.work.next')

let win: BrowserWindow | undefined
let host: Backend | undefined
let boot: Promise<void> | undefined
let notificationTarget: string | undefined
function deliverTarget() {
  if (notificationTarget && win && !win.isDestroyed() && trusted(win.webContents))
    win.webContents.send('cw:open-task', notificationTarget)
}
let quitting: Promise<void> | undefined
let closed = false
const stateFile = join(profile, 'bounds.json')
function initialBounds() {
  try {
    const { x, y, width, height } = JSON.parse(readFileSync(stateFile, 'utf8')) as Rectangle
    if ([x, y, width, height].every(Number.isInteger) && width >= 740 && height >= 520) {
      const area = screen.getDisplayMatching({ x, y, width, height }).workArea
      if (
        x + 120 > area.x &&
        x < area.x + area.width - 120 &&
        y >= area.y &&
        y < area.y + area.height - 60
      )
        return { x, y, width: Math.min(width, area.width), height: Math.min(height, area.height) }
    }
  } catch {}
  return {
    width: Math.min(1360, screen.getPrimaryDisplay().workArea.width),
    height: Math.min(880, screen.getPrimaryDisplay().workArea.height),
  }
}
function focus() {
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
function trusted(sender: WebContents) {
  return sender === win?.webContents && !!host && sender.getURL().startsWith(host.url + '/')
}
function windowFor(url: string) {
  const window = (win = new BrowserWindow({
    ...initialBounds(),
    minWidth: 720,
    minHeight: 500,
    show: false,
    title: 'CogineWork Next',
    backgroundColor: '#f6f7f9',
    ...(mac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 17, y: 14 } }
      : { autoHideMenuBar: true }),
    webPreferences: {
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  }))
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, respond) =>
    respond(false),
  )
  window.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) void shell.openExternal(target).catch(() => {})
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, target) => {
    if (!target.startsWith(url + '/')) event.preventDefault()
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    if (!quitting && details.reason !== 'clean-exit') void recover(tr('工作台页面意外退出'), false)
  })
  window.once('ready-to-show', focus)
  window.on('close', () => {
    if (window.isFullScreen() || window.isMaximized()) return
    try {
      writeFileSync(stateFile, JSON.stringify(window.getBounds()), { mode: 0o600 })
    } catch {}
  })
  window.once('closed', () => {
    if (win === window) win = undefined
  })
  return window.loadURL(url + '/')
}
function openWeb() {
  const url = win?.webContents.getURL()
  if (!url || !host || !url.startsWith(host.url + '/')) return
  return shell.openExternal(url)
}
// The local host may listen on a different port after a restart. Keep the
// desktop preference with window settings rather than origin-bound web data.
const preferenceFile = join(profile, 'language')
function readLanguage() {
  try {
    return languagePreference(readFileSync(preferenceFile, 'utf8').trim())
  } catch {
    return 'auto'
  }
}
let preference: LanguagePreference = readLanguage()
let menuLanguage: string | undefined
function syncLanguage() {
  const language = languageFor(preference, app.getPreferredSystemLanguages()[0] || app.getLocale())
  if (menuLanguage !== language) {
    menuLanguage = language
    useMenuLanguage(language)
    installMenu()
  }
  return { language, preference }
}

function integrate() {
  syncLanguage()
  ipcMain.handle('cw:language', (event, value: unknown) => {
    if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame)
      throw Error('Workspace unavailable')
    if (value !== undefined && value === languagePreference(value)) {
      preference = languagePreference(value)
      try {
        writeFileSync(preferenceFile, preference, { mode: 0o600 })
      } catch {
        // Keep the in-memory choice even if the profile is read-only.
      }
    }
    return syncLanguage()
  })
  registerCompanion(trusted)
  ipcMain.handle('cw:launcher', (event): DesktopLaunch | undefined => {
    if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame) return
    const windows = process.platform === 'win32'
    return {
      command: process.execPath,
      entry: join(app.getAppPath(), 'dist', 'host', 'main.js'),
      home: root,
      shell: windows ? 'powershell' : 'sh',
      cli: app.isPackaged
        ? join(mac ? process.resourcesPath : dirname(process.execPath), windows ? 'cw.cmd' : 'cw')
        : undefined,
    }
  })
  ipcMain.handle('cw:folder', async (event) => {
    if (!win || !trusted(event.sender)) return
    const result = await dialog.showOpenDialog(win, {
      title: tr('选择工作目录'),
      properties: ['openDirectory'],
    })
    return result.canceled ? undefined : result.filePaths[0]
  })
  ipcMain.handle('cw:reveal', async (event, id: unknown) => {
    if (!trusted(event.sender) || typeof id !== 'string') return false
    const endpoint = loadEndpoint(root)
    if (host?.url !== endpoint.url) return false
    const status = await new Client(endpoint.url, endpoint.secret).publication(
      id,
      AbortSignal.timeout(8000),
    )
    if (!status.file || !trusted(event.sender)) return false
    shell.showItemInFolder(status.file)
    return true
  })
  ipcMain.handle('cw:web', (event) => {
    if (trusted(event.sender)) return openWeb()
  })
  // A click can reopen the window between WebContents creation and React
  // mounting. Keep only the latest navigation target until the client accepts it.
  ipcMain.on('cw:task-ready', (event) => {
    if (trusted(event.sender)) deliverTarget()
  })
  ipcMain.on('cw:task-received', (event, id) => {
    if (trusted(event.sender) && id === notificationTarget) notificationTarget = undefined
  })
  ipcMain.on('cw:notify', (event, title, body, taskId) => {
    if (
      !trusted(event.sender) ||
      win?.isFocused() ||
      !Notification.isSupported() ||
      typeof title !== 'string' ||
      typeof body !== 'string' ||
      typeof taskId !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(taskId)
    )
      return
    const notification = new Notification({
      title: title.slice(0, 80),
      body: body.slice(0, 140),
      silent: true,
    })
    notification.once('click', () => {
      notificationTarget = taskId
      if (!win || win.isDestroyed()) start()
      else {
        focus()
        deliverTarget()
      }
    })
    notification.show()
  })
}

function installMenu() {
  const menu: MenuItemConstructorOptions[] = [
    ...(mac ? [{ role: 'appMenu' as const }] : []),
    {
      label: tr('工作台'),
      submenu: [
        {
          label: tr('新建任务'),
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => {
            focus()
            win?.webContents.send('cw:new')
          },
        },
        { label: tr('在浏览器打开'), click: () => void openWeb() },
        { type: 'separator' },
        { role: 'close', label: tr('关闭窗口') },
        ...(!mac ? [{ role: 'quit' as const, label: tr('退出') }] : []),
      ],
    },
    { role: 'editMenu', label: tr('编辑') },
    {
      label: tr('显示'),
      submenu: [
        { role: 'reload', label: tr('重新载入') },
        { type: 'separator' },
        { role: 'resetZoom', label: tr('实际大小') },
        { role: 'zoomIn', label: tr('放大') },
        { role: 'zoomOut', label: tr('缩小') },
        { role: 'togglefullscreen', label: tr('切换全屏') },
      ],
    },
    { role: 'windowMenu', label: tr('窗口') },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu))
}
let recovering = false
async function recover(detail: string, restartHost: boolean) {
  if (quitting || recovering) return
  if (process.env.CW_TESTING === '1') {
    console.error('Desktop failed:', detail)
    app.quit()
    return
  }
  recovering = true
  try {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      title: 'CogineWork Next',
      message: restartHost ? tr('工作主机无法继续运行') : tr('需要重新载入工作台'),
      detail,
      buttons: [tr('重试'), tr('退出')],
      defaultId: 0,
      cancelId: 1,
    })
    if (response !== 0) {
      app.quit()
      return
    }
    if (restartHost) {
      await host?.close()
      host = undefined
    } else if (win) {
      win.reload()
      return
    }
    recovering = false
    start()
  } finally {
    recovering = false
  }
}
function start() {
  if (quitting || boot) return
  boot = (async () => {
    host ??= await backend(root, () => {
      if (!quitting) void recover(tr('已提交的工作保留在本机。可以重新启动主机。'), true)
    })
    if (quitting) return
    if (!win) await windowFor(host.url)
    else if (!trusted(win.webContents)) await win.loadURL(host.url + '/')
    else focus()
  })()
    .catch((err) => {
      void recover(err instanceof Error ? err.message : tr('启动失败'), true)
    })
    .finally(() => {
      boot = undefined
    })
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (app.isReady()) start()
  })
  app.on('activate', () => {
    if (app.isReady()) start()
  })
  app.on('window-all-closed', () => {
    if (!mac) app.quit()
  })
  app.on('before-quit', (event) => {
    if (closed) return
    event.preventDefault()
    quitting ??= (async () => {
      await boot
      await host?.close()
    })().finally(() => {
      closed = true
      app.quit()
    })
  })
  void app.whenReady().then(() => {
    integrate()
    start()
  })
}
