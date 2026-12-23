import { translator } from './translate.ts'

export const messages = {
  收起任务码: 'Hide task code',
  已配对设备打开当前任务: 'Open current task on a paired device',
  任务二维码: 'Task QR code',
  '请用已配对的浏览器打开。这个码只包含任务地址，不授予访问权限。':
    'Open with a paired browser. This code only contains the task link and grants no access.',
  '主机已通过此地址连回本机。手机网络可能不同。':
    'The host reached this workspace through that address. Your phone may use a different network.',
  '未能连回主机。请检查站点证书和两端转发进程。':
    'Couldn’t reach the host. Check the site certificate and both relay processes.',
  '未能连回主机。请核对站点地址、网络和转发设置。':
    'Couldn’t reach the host. Check the site address, network and forwarding settings.',
  正在检查: 'Checking',
  检查入口: 'Test connection',
  '自建转发 · 配对仍由本机确认': 'Self-hosted relay · Pairing still requires confirmation on this host',
  从主机测试此地址能否连回这里: 'Check whether the host can reach this workspace at that address',
  在同一网络接续工作: 'Continue on the same network',
  '让手机或另一台电脑连接到这台主机。扫码后需要在主机上确认。':
    'Connect a phone or another computer to this host. Confirm on the host after scanning.',
  本机网络: 'Local network',
  '局域网直连使用明文 HTTP，请仅在可信网络开启。退出主机后入口会关闭，已配对设备的授权会保留。':
    'Direct connections use unencrypted HTTP. Use only on a trusted network. Quitting the host closes the address but keeps paired devices authorized.',
  开启局域网连接: 'Enable local network access',
  '暂未找到私网地址。请检查 Wi-Fi 或有线网络。':
    'No private address found. Check your Wi-Fi or wired connection.',
  '使用自己的 HTTPS 地址': 'Use your own HTTPS address',
  '设置 ': 'Set ',
  ' 并重启主机。将该地址转发到独立远程端口 ':
    ' and restart the host. Forward that address to the dedicated remote port ',
  '。请始终保留本机端口只供本机使用。': '. Keep the local port accessible only from this computer.',
  '只有出站连接时，可用 ': 'For outbound-only connections, use ',
  ' 准备自建转发。发布步骤见项目的 Connect 部署说明。':
    ' to set up your own relay. See the Connect deployment guide for instructions.',
  恢复连接: 'Resume access',
  暂停远程: 'Pause remote access',
  关闭局域网入口: 'Disable local network access',
  '{0} 正在申请{1}': '{0} requests {1} access',
  查看: 'view',
  控制: 'control',
  '请核对另一端的数字。确认后，此设备可以访问当前空间。':
    'Check the number on the other device. Confirming grants access to this workspace.',
  拒绝: 'Deny',
  仅允许查看: 'Allow viewing only',
  确认连接: 'Confirm connection',
  配对二维码: 'Pairing QR code',
  '请用新设备扫码，或输入下面的一次性邀请码。':
    'Scan with the new device or enter the one-time invitation code below.',
  '{0} 前有效': 'Valid until {0}',
  '复制失败，请扫码或手动输入邀请码':
    'Copy failed. Scan the QR code or enter the invitation code manually.',
  复制链接: 'Copy link',
  新设备权限: 'New device access',
  '可控制 · 可以发起和继续任务': 'Control · Start and continue tasks',
  '仅查看 · 可以阅读和下载': 'View only · Read and download',
  配对后打开当前任务: 'Open current task after pairing',
  '授权范围是当前工作空间，包含其他任务。': 'Access covers the whole workspace, including other tasks.',
  生成配对码: 'Create pairing code',
  '{0} · 有效至 {1}': '{0} · Valid until {1}',
  可控制: 'Control',
  仅查看: 'View only',
  确认权限: 'Approval permissions',
  改名: 'Rename',
  确认权限已更新: 'Approval permissions updated',
  设备名称已更新: 'Device renamed',
  此设备已无访问权限: 'This device no longer has access',
  可确认的操作: 'Actions this device can approve',
  修改设备名称: 'Rename device',
  撤销设备访问: 'Revoke device access',
  '{0} · {1} 申请': '{0} · Requested {1}',
  '勾选后，这台设备可以逐次允许或拒绝对应的请求。每次仍需查看参数并确认。':
    'This device can approve or deny each selected request after reviewing its arguments.',
  '当前没有已启用的连接器写入操作。': 'No connector write actions enabled.',
  '部分连接器已变更，旧权限不再匹配。保存时会移除这些权限。':
    'Some connectors changed. Outdated permissions will be removed when you save.',
  '未勾选的操作、修改原件和本机工具仍在主机确认。':
    'Unselected actions, edits to originals and local tools still require confirmation on the host.',
  新设备名称: 'New device name',
  '这台设备需要重新配对才能访问。主机上的工作会继续运行。':
    'This device will need to pair again. Work on the host will continue.',
  '未收到回执，暂时无法核对设备。请恢复连接后重新核对。':
    'No receipt received. Reconnect to check this device again.',
  '当前设备信息与预期不符，请返回列表重新核对。':
    'Device details no longer match. Go back to the list and check again.',
  返回设备列表: 'Back to devices',
  保存权限: 'Save permissions',
  保存名称: 'Save name',
  确认撤销: 'Confirm revocation',
  '正在核对设备…': 'Checking device…',
  '正在提交…': 'Submitting…',
  已连接窗口: 'Connected window',
  请处理后在对话中交还: 'Return control in the conversation when you’re done',
  '下一条已附上 · 取消': 'Attached to next message · Remove',
  附到下一条消息: 'Attach to next message',
  交回助手: 'Return to assistant',
  我来接管: 'Take over',
  断开窗口: 'Disconnect window',
  已复制命令: 'Command copied',
  已复制启动配置: 'Launch configuration copied',
  '已选中文字，请按复制快捷键。': 'Text selected. Use your copy shortcut.',
  '无法读取安装位置，请重新打开桌面端。': 'Can’t find the installation. Reopen the desktop app.',
  接入方式: 'Connection type',
  应用标识: 'Application ID',
  '一个应用使用一个固定标识。默认只共享该标识创建的任务及后续对话。':
    'Use a stable ID for each app. By default, only tasks created by that ID and their follow-up messages are shared.',
  '请输入 1 至 64 个英文字母、数字、下划线或连字符。':
    'Enter 1–64 letters, digits, underscores or hyphens.',
  'PowerShell 命令': 'PowerShell command',
  终端命令: 'Terminal command',
  启动配置: 'Launch configuration',
  '{0}使用时保持工作台或独立主机运行。移动应用后请重新复制。':
    '{0}Keep the workspace or standalone host running. Copy again if you move the app.',
  '在本机查看主机状态。把 status 换成 help 查看全部命令。':
    'Check host status locally. Replace status with help to see all commands.',
  '合并到支持 mcpServers 的本机客户端。使用其他格式时，请保留命令、参数和环境变量。':
    'Merge into a local client that supports mcpServers. Keep the command, arguments and environment variables if adapting the format.',
  '在编辑器中添加自定义 ACP Agent，按编辑器的格式填写命令、参数和环境变量。':
    'Add a custom ACP agent to your editor using its format for the command, arguments and environment variables.',
  复制命令: 'Copy command',
  复制配置: 'Copy configuration',
  '无法读取摘录，可能已过期。请回到原页面重新摘录。':
    'Can’t read this clip. It may have expired. Return to the original page and clip it again.',
  网页摘录: 'Web clipper',
  '摘录已过期或扩展不可用。请在原网页重新打开扩展。':
    'The clip expired or the extension is unavailable. Reopen it on the original page.',
  '将添加为文件，保留草稿已有的内容。确认发送后，助手才能使用。':
    'Adds a file without replacing your draft. The assistant can use it only after you send.',
  '这份分享已处理或过期。': 'Already handled or expired.',
  '工作台已切换，请重新选择任务。': 'The workspace changed. Choose a task again.',
  '已加入草稿，确认后再发送': 'Added to the draft. Review before sending.',
  '{0} 份分享待接收': 'Incoming shares: {0}',
  接收分享: 'Receive share',
  知道了: 'Got it',
  '暂存在此设备上，48 小时内可接收。': 'Stored on this device for up to 48 hours.',
  添加到: 'Add to',
  '新任务 · {0}': 'New task · {0}',
  '只追加到所选草稿。确认后，附件会上传到「{0}」，不会自动发送给助手。':
    'Append to the selected draft only. After confirmation, files will upload to “{0}” without sending a message to the assistant.',
  丢弃: 'Discard',
  稍后: 'Later',
  分享工程包: 'Share project',
  分享原件: 'Share original',
  '下载的文件不完整，请重试。': 'Download incomplete. Try again.',
  '此设备无法直接分享这种格式。请先下载原件。':
    'This device can’t share this format directly. Download the original first.',
  '第 {0} 版 · ': 'v{0} · ',
  '含素材{0}': 'Includes media{0}',
  '在系统分享菜单中选择接收方。只会带上这份文件，不会附上工作台地址或对话。':
    'Choose a recipient in the system share menu. Only this file will be shared. The workspace address and conversation stay private.',
  下载文件: 'Download file',
  打开系统分享: 'Open share menu',
  '窗口连接结束。{0}': 'Window disconnected. {0}',
  '请在目标标签页重新打开扩展。': 'Reopen the extension on the target tab.',
} as const

export const tr = translator(messages)
