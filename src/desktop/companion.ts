import { tr } from './messages.ts'
import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { openMacWindow } from './mac-window.ts'
import { randomUUID } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { operate } from '../browser/operate.ts'
import {
  requestSchema,
  windowResult,
  type WindowRequest,
  type WindowResult,
} from '../protocol/window.ts'

type Companion = { label: string; run: (r: WindowRequest) => Promise<WindowResult>; close: () => void }

async function localDocument(parent: BrowserWindow): Promise<Companion | undefined> {
  const choice = await dialog.showOpenDialog(parent, {
    title: tr('选择本地交互文档'),
    properties: ['openFile'],
    filters: [{ name: tr('单文件网页'), extensions: ['html', 'htm'] }],
  })
  const path = choice.filePaths[0]
  if (choice.canceled || !path) return
  const info = await stat(path)
  if (!info.isFile() || info.size > 6_000_000 || !/[.]html?$/i.test(path))
    throw Error(tr('请选择 6 MB 以内的单文件网页。'))
  const html = await readFile(path)
  const view = new BrowserWindow({
    width: 920,
    height: 720,
    show: false,
    autoHideMenuBar: true,
    title: tr('独立文档窗口'),
    webPreferences: {
      partition: 'cw-companion-' + randomUUID(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      backgroundThrottling: false,
    },
  })
  const contents = view.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.session.setPermissionRequestHandler((_c, _p, reply) => reply(false))
  contents.session.setPermissionCheckHandler(() => false)
  contents.session.on('will-download', (e) => e.preventDefault())
  contents.session.webRequest.onBeforeRequest((req, reply) =>
    reply({ cancel: !req.url.startsWith('data:') && !req.url.startsWith('blob:') }),
  )
  contents.on('will-navigate', (e) => e.preventDefault())
  contents.on('will-attach-webview', (e) => e.preventDefault())
  const close = () => {
    if (!view.isDestroyed()) view.destroy()
  }
  try {
    await view.loadURL('data:text/html;charset=UTF-8;base64,' + html.toString('base64'))
    view.showInactive()
  } catch (error) {
    close()
    throw error
  }
  return {
    label: basename(path).slice(0, 160),
    close,
    async run(r) {
      if (
        view.isDestroyed() ||
        contents.isDestroyed() ||
        !contents.getURL().startsWith('data:text/html')
      )
        return { state: 'closed' }
      if (r.action === 'focus') {
        view.show()
        view.focus()
      }
      // Only a fixed operation and validated data cross the isolated world.
      // The untrusted document never receives IPC access, a file URL or a host cookie.
      const code = '(' + operate.toString() + ')(' + JSON.stringify(r) + ',"null")'
      const value = await contents.executeJavaScriptInIsolatedWorld(1081, [{ code }])
      return windowResult.parse(value)
    },
  }
}

async function nativeWindow(win: BrowserWindow) {
  // Choosing the foreground app is always initiated locally. Show the actual
  // title for a final confirmation before handing any data to the renderer.
  const proceed = await dialog.showMessageBox(win, {
    title: tr('选择应用窗口'),
    type: 'question',
    message: tr('请在 5 秒内切换到想连接的应用窗口'),
    detail: tr(
      '开始后，用 ⌘ Tab 或点选窗口。工作台随后会回来，请核对窗口标题再连接。应用需要 macOS 辅助功能权限。',
    ),
    buttons: [tr('开始选取'), tr('取消')],
    cancelId: 1,
    defaultId: 0,
  })
  if (proceed.response !== 0) return
  await delay(5000)
  if (win.isDestroyed()) return
  let picked: Companion | undefined
  try {
    picked = await openMacWindow()
    if (win.isDestroyed()) {
      picked.close()
      return
    }
    win.show()
    const confirm = await dialog.showMessageBox(win, {
      title: tr('确认应用窗口'),
      type: 'question',
      message: picked.label,
      detail: tr(
        '附到消息后，窗口中可读取的文字和控件会发给所选模型。填写和点击可实际更改应用，每次都会先请你确认。断开不会关闭原应用。',
      ),
      buttons: [tr('连接此窗口'), tr('取消')],
      cancelId: 1,
      defaultId: 1,
    })
    if (confirm.response === 0) return picked
    picked.close()
  } catch (e) {
    picked?.close()
    if (!win.isDestroyed()) {
      win.show()
      await dialog.showMessageBox(win, {
        type: 'info',
        message: tr('未能连接应用窗口'),
        detail: e instanceof Error ? e.message : tr('请检查辅助功能权限。'),
      })
    }
  }
}
export function registerCompanion(trusted: (sender: WebContents) => boolean) {
  const opened = new Map<string, Companion & { owner: WebContents }>()
  ipcMain.handle('cw:window-select', async (event) => {
    if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame) return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return
    const native = process.platform === 'darwin'
    const result = await dialog.showMessageBox(win, {
      type: 'question',
      title: tr('连接窗口'),
      message: tr('选择本轮助手可以读取和操作的窗口'),
      detail: tr(
        '本地交互文档将在独立窗口打开，不会改动原文件。断开后关闭临时窗口。每次填写、点击或选择均需你确认。',
      ),
      buttons: native
        ? [tr('打开本地交互文档'), tr('选择已打开的应用窗口'), tr('取消')]
        : [tr('打开本地交互文档'), tr('取消')],
      cancelId: native ? 2 : 1,
      defaultId: 0,
    })
    const selected =
      result.response === 0
        ? await localDocument(win)
        : native && result.response === 1
          ? await nativeWindow(win)
          : undefined
    if (!selected) return
    if (
      win.isDestroyed() ||
      event.sender.isDestroyed() ||
      !trusted(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      selected.close()
      return
    }
    const id = randomUUID()
    const owner = event.sender
    const clear = () => {
      if (!opened.delete(id)) return
      owner.off('destroyed', clear)
      owner.off('did-start-navigation', navigate)
      selected.close()
    }
    // Moving from the composer to a task changes the hash in this document.
    const navigate = (nav: { isMainFrame: boolean; isSameDocument: boolean }) => {
      if (nav.isMainFrame && !nav.isSameDocument) clear()
    }
    opened.set(id, { ...selected, owner, close: clear })
    owner.once('destroyed', clear)
    owner.on('did-start-navigation', navigate)
    return { id, label: selected.label }
  })
  ipcMain.handle('cw:window-action', async (event, id: string, raw: unknown) => {
    if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame)
      return { state: 'closed' }
    const selected = opened.get(id)
    const parsed = requestSchema.safeParse(raw)
    if (!selected || selected.owner !== event.sender || !parsed.success) return { state: 'closed' }
    try {
      return await selected.run(parsed.data)
    } catch {
      return { state: 'uncertain' }
    }
  })
  ipcMain.on('cw:window-release', (event, id: string) => {
    if (!trusted(event.sender) || event.senderFrame !== event.sender.mainFrame) return
    const current = opened.get(id)
    if (current?.owner === event.sender) current.close()
  })
}
