import type { Language } from '../protocol/language.ts'

const english = {
  重试: 'Try again',
  新建任务: 'New task',
  选择工作目录: 'Choose a working folder',
  取消: 'Cancel',
  编辑: 'Edit',
  等待工作主机超时: 'Timed out waiting for the workspace host',
  工作主机已退出: 'The workspace host exited',
  工作主机响应无效: 'Invalid response from the workspace host',
  选择本地交互文档: 'Choose a local interactive document',
  单文件网页: 'Single-file web page',
  '请选择 6 MB 以内的单文件网页。': 'Choose a single-file web page up to 6 MB.',
  独立文档窗口: 'Standalone document window',
  选择应用窗口: 'Choose an application window',
  '请在 5 秒内切换到想连接的应用窗口': 'Switch to the window you want to connect within 5 seconds',
  '开始后，用 ⌘ Tab 或点选窗口。工作台随后会回来，请核对窗口标题再连接。应用需要 macOS 辅助功能权限。':
    'After starting, use ⌘ Tab or click a window. When you return here, check its title before connecting. This app needs macOS Accessibility permission.',
  开始选取: 'Start selection',
  确认应用窗口: 'Confirm application window',
  '附到消息后，窗口中可读取的文字和控件会发给所选模型。填写和点击可实际更改应用，每次都会先请你确认。断开不会关闭原应用。':
    'Attaching the window to a message sends readable text and controls to the selected model. Filling fields and clicking can change the app. You’ll confirm each action. Disconnecting leaves the app open.',
  连接此窗口: 'Connect this window',
  未能连接应用窗口: 'Couldn’t connect the application window',
  '请检查辅助功能权限。': 'Check Accessibility permissions.',
  连接窗口: 'Connect window',
  选择本轮助手可以读取和操作的窗口: 'Choose a window for the assistant to read and operate this turn',
  '本地交互文档将在独立窗口打开，不会改动原文件。断开后关闭临时窗口。每次填写、点击或选择均需你确认。':
    'Local documents open in a separate window without changing the original. Disconnecting closes the temporary window. You’ll confirm each entry, click or selection.',
  打开本地交互文档: 'Open a local interactive document',
  选择已打开的应用窗口: 'Choose an open application window',
  '当前系统不提供 macOS 辅助功能。': 'macOS Accessibility is unavailable on this system.',
  '请先在系统设置的「隐私与安全性 → 辅助功能」中允许本应用，再连接窗口。':
    'Allow this app in System Settings → Privacy & Security → Accessibility before connecting a window.',
  '未选到可操作的窗口。请切换到目标应用的普通窗口再试。':
    'No usable window selected. Switch to a standard window of the target app and try again.',
  工作台页面意外退出: 'The workspace window closed unexpectedly',
  工作台: 'Workspace',
  在浏览器打开: 'Open in Browser',
  关闭窗口: 'Close Window',
  退出: 'Quit',
  显示: 'View',
  重新载入: 'Reload',
  实际大小: 'Actual Size',
  放大: 'Zoom In',
  缩小: 'Zoom Out',
  切换全屏: 'Toggle Full Screen',
  窗口: 'Window',
  工作主机无法继续运行: 'The workspace host can’t continue',
  需要重新载入工作台: 'Reload the workspace',
  '已提交的工作保留在本机。可以重新启动主机。':
    'Submitted work is saved locally. You can restart the host.',
  启动失败: 'Startup failed',
} as const

let language: Language = 'en'
export function useMenuLanguage(next: Language) {
  language = next
}
export function tr(message: keyof typeof english) {
  return language === 'en' ? english[message] : message
}
