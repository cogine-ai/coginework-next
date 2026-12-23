# 运行与接入指南

[回到首页](../README.zh-CN.md) · [换材料复算](methods.md) · [连接手机](connect.md) · [贡献指南](../CONTRIBUTING.zh-CN.md)

## 第一次启动

先按[源码步骤](../README.zh-CN.md#从源码开始)安装依赖和构建。所有命令都从仓库根目录执行。网页里的「本地工具」可以直接生成工作簿、文档和画布。需要自然语言规划、追问和调用工具时，再[连接模型](#接入模型)。

### 切换语言

桌面应用默认跟随操作系统，网页和手机端默认跟随浏览器。中文环境显示简体中文，其他环境显示英文。打开「设置 → 语言」（Settings → Language），可切换到 English 或简体中文。选择「跟随系统」（Use system language）恢复自动选择。

- 配对页也可以选语言。同一台主机上的任务，手机和电脑可以分别使用不同语言。同一浏览器中相同站点的标签页会同步选择。网页剪藏扩展跟随 Chrome 的界面语言。
- 切换界面语言会保留草稿和正在编辑的文件。已发送的消息、助手的工作说明、模型回复及文件内容保持原样。如需指定回复语言，可在消息或助手工作说明中明确要求。
- 两套本地命令均可直接使用。例如，给 [orders.csv](../examples/materials/orders.csv) 发送 `/表格 华东`，或给 [orders.en.csv](../examples/materials/orders.en.csv) 发送 `/report East`。命令决定新报表的语言，筛选值要与原表一致。

### 先用临时工作空间

主机默认把任务、附件和配置放在 `~/.coginework-next`。若已运行另一份工作台，给试用版另建数据目录和端口。第二个终端中的命令也要设置同一个 `CW_HOME`。

macOS 或 Linux

```sh
export CW_HOME="$(mktemp -d)"
echo "$CW_HOME"
npm start -- --port 0
```

Windows PowerShell

```powershell
$env:CW_HOME = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
Write-Output $env:CW_HOME
npm start -- --port 0
```

打开终端打印的地址。按 Ctrl+C 停止本次主机。临时目录会留在系统临时区，请把想保留的文件另存到持久位置。正常使用时无需设置临时目录。完整工作区请按[备份步骤](migration.md#next-备份与恢复)操作。

### 如果没有看到预期结果

| 现象 | 先检查 |
| --- | --- |
| 安装或构建报错 | 在含 `package-lock.json` 的目录检查 `node -v` 和 `npm -v`，使用 [.nvmrc](../.nvmrc) 指定的 Node 版本。首次安装需连 npm 注册表 |
| 端口被占用 | 运行 `npm start -- --port 0`，用本次打印的地址。如果同一个工作区已有主机，先用 `node dist/host/main.js status` 找到它 |
| 只显示本地工具 | 主机没有选用可用的对话模型。本地范例仍可运行。检查模型设置和本地服务 |
| 想确认环境是否可用 | 构建后运行 `npm run test:source`。它使用两个先后启动的临时进程，测试方法导入、文件校验、换表、重启后读回及许可下载。无需账号 |
| 选择了方法却找不到新材料入口 | 回到「方法库」列表，点方法名右侧的「试用」。点名称进入的是方法编辑页 |

## 让助手实际做一件事

可以直接说明交付条件、哪些事能先做、下一份材料会补充还是替换旧版。助手会在原任务里接着做。补件、成组撤销和试用改过的方法，见[回答、复核和外部操作](agent-delivery.md)。在「使用方法」中勾选「独立复核」，可以让模型用新的上下文核对原件、跨轮要求和初稿。

长任务可以在「使用方法 → 并行查证」分配只读助手。打开「本轮变更」查看目录和成果变化。遇到缺件，可从「还有待办」继续。需要助手代填表单时，先[连接选中的网页或桌面窗口](extensions.md#把窗口交给助手)，每次填写和点击都能先核对。

关联工作目录后，可以直接说「按分柜.csv 更新北站/封存.md 和南站/封存.md 的柜号，写回两份原件」。给出相对路径可区分同名文件。每份都能[单独审阅、应用和撤销](agent-delivery.md#把改稿应用到原文件)。如需[按两版规则逐项比较](agent-delivery.md#按两版规则逐项比较)，请指定唯一编号列。手机可以[确认指定的连接器操作](connect.md#让手机处理指定的请求)。[放映排期](extensions.md#带着说明和程序一起导入)演示了技能怎样读取附带的规则、处理附件并交回一份可编辑的场次表。

**先试一件能中途接手的事。** 选一个支持工具的模型，添加资料，告诉助手「先问我准备哪一版。在等我回复期间，先读完资料，列出两版都要的东西。等我选定再写交接单。」问题出现后可以直接回答，也可以先看它整理了什么。已有任务可在原问题下补充独立准备要求。

想试改稿或互动成果，可以请它只改工作目录里一份 JSON 的一个字段，或做一个用本地存储保留勾选状态的单文件网页。前者可先对比再应用，后者保留每位读者自己的进度。[工作细节与边界](agent-delivery.md#等人期间先做准备)

**继续试用本地工具。** 在输入区选择「本地工具」。希望完全跳过模型发现时，用 `CW_OFFLINE=1 npm start` 启动。PowerShell 里可以先设 `$env:CW_OFFLINE='1'`，再执行 `npm start`。此选项只影响模型。

1. 点「分析表格」再发送。应收到华东净额 2,350.00 元，打开工作簿能看到明细和公式。
2. 点 A102 对应的退款格 E6，填 50，保存并复算。新版应为 2,300.00 元，切回第一版仍为 2,350.00 元。
3. 在回复下点「保存为方法」。新建任务，从「方法」选中刚才的做法，添加 [下月数据](../examples/next_month.csv)，输入「华北」。新表应为 3,250.00 元。
4. 可继续尝试 [自选列、公式与分组](office.md#自选列和分组)，将笔记生成为 Word 或 PowerPoint、[填写 PDF 表单](office.md#填写-pdf-表单)，用 [关键词和单元格定位原文](office.md#定位原文)，或用 `/海报` 和 `/剪辑` 创建可重开的工程。输入 `/` 查看命令，输入 `@` 查找资料。

另一终端可以查看刚才的任务，也可以发起独立工作。本文其余位置用 `cw` 代表 `node dist/host/main.js`。本地开发也可用 `npm run cw --` 运行源文件。

```sh
node dist/host/main.js status
node dist/host/main.js send "/表格 华东" --file examples/materials/orders.csv --require workbook --wait
node dist/host/main.js tasks 华东
node dist/host/main.js help
```

**从聊天软件继续工作**　[飞书](integrations.md#飞书私聊和群聊)使用主动长连接。在私聊里引用自己发送的订单表，输入 `/表格 华东`，可直接收回工作簿。[Telegram](integrations.md#telegram-文字渠道)使用 webhook。两个入口均默认关闭，可以在同一主机启用。

## 接入模型

选择支持工具调用的模型，先尝试用自然语言完成上面的任务。需要模型理解图片时选有视觉能力的模型。本地 OCR 也可单独提取中英文印刷体。

- **本地模型**　发现已有的 [Ollama](https://docs.ollama.com/api/openai-chat-completions) 本机服务后，优先使用发现的本地模型。主机不会下载模型。设置 `CW_OLLAMA=0` 可关闭发现。
- **兼容服务**　在主机「设置」的模型面板添加地址、凭据和模型。支持读取目录或手动填入。持久化配置含明文凭据，位于数据目录的 `models.json`，请仅在可信主机上使用。也可以只提供启动环境变量。
- **环境变量**　`CW_BASE_URL` 指向 OpenAI 兼容的 API 根地址，`CW_MODEL` 为逗号分隔的模型名。可选 `CW_API_KEY`、`CW_CONTEXT`、`CW_VISION=1`。`CW_PROVIDERS=openai,anthropic` 只启用显式选择且有对应环境密钥的内置服务。`CW_DEFAULT_MODEL` 使用 `cw status` 列出的完整标识，如 `custom/my-model`。
- **资料去向**　选择外部模型或工具时，相应输入会送至该服务。启用前检查资料和工具范围。日常使用没有强制的中心账号或云中继。

## 桌面与开发

### 已在其他机器构建的桌面目录

解压与系统和处理器匹配的包，在 macOS 打开 `CogineWork Next.app`，Windows 打开 `CogineWork Next.exe`，Linux 在终端运行 `"./CogineWork Next"`。保留应用的完整目录。桌面包内含运行时和离线示例，无需先装 Node.js。进入「扩展 → 从其他应用使用工作台」，可复制命令行、MCP 或 ACP 的[本机配置](integrations.md#从桌面包接入)。桌面版与下文的本地 Web 版共享数据目录规则，可以直接从「本地工具」开始。

### 本机开发

```sh
node node_modules/electron/install.js
npm run desktop
```

先按[首页](../README.zh-CN.md#从源码开始)安装并构建。桌面端优先连接同目录已有主机，找不到就启动自己管理的子进程。需要关窗后仍持续工作的计划或渠道时，单独运行 `npm start`。视频导出需要主机可找到带 libx264、AAC 的 FFmpeg 和同目录 ffprobe，可用 `CW_FFMPEG` 指向可执行文件。

| 目的 | 命令或入口 |
| --- | --- |
| 开发时监看文件 | `npm run dev`，默认使用 `.cw/dev` 和 4746 端口，界面重新构建后手动刷新 |
| 创建当前平台应用目录 | `npm run package:desktop`，输出到 `release/` |
| 指定桌面目标 | 例如 `npm run package:desktop -- --platform win32 --arch x64`。平台参数支持 darwin、linux、win32，架构支持 arm64、x64。交叉打包仍需在目标机验收 |
| 自部署 | [单机与 Docker Compose](connect.md#在自有服务器部署) |
| 类型、主机行为和构建 | `npm run check` |
| 包含浏览器回归 | [准备浏览器与证据目录](../.agents/skills/verify-coginework/SKILL.md) 后执行 `npm run verify` |
