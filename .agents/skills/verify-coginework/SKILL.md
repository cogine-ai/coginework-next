---
name: verify-coginework
description: Verify CogineWork Next from a clean checkout through the built CLI, workbench, device pairing, editable deliverables, recovery and optional distribution tests. Use for acceptance, regression or release checks in this project.
---

# 验收 CogineWork Next

从有 `package-lock.json` 的项目根目录开始。用 Node 24.24.0 和 npm，在空副本安装。以下用 POSIX shell。不要继承个人数据目录、模型密钥、渠道或远程配置。测试命令使用独立的临时主机、回环端口和用户目录。用新目录保存每一次验收证据。

```sh
node --version
npm ci --ignore-scripts
export CW_EVIDENCE="$PWD/artifacts/check-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$CW_EVIDENCE"
npm run build
npm run test:source
npm run test:lifecycle
cat "$CW_EVIDENCE/lifecycle/result.json"
```

**源码首跑**　`test:source` 会在独立主机核对许可和扩展下载、方法导入、样例工作簿、重启和换料后的结果。`npm run test:web -- e2e/method-directory.spec.ts --workers=1` 通过工作台读回两份下载件，核对首页的 21 箱和 57 箱。`node --test test/repository.test.ts` 另行检查许可、版本和文档链接。

**最小真实验收**　[生命周期驱动](../../../scripts/test-lifecycle.mjs) 从项目外启动构建后的 CLI。它预览合成的旧版 ZIP，确认未创建目标，导入两次，启动主机并检查网页和脚本，可通过 `status` 读取同一地址。用同一请求提交两次表格，核对轮次，确认运行时无法抢占备份。退出、备份、恢复、再次启动，按原编号定位并下载工作簿。结果文件应记录输入和成果各 1 件、重复导入 7 项未改变、主机身份与代次已更新。打开 `lifecycle/restored.xlsx`，最后一行 F9 应为 2350。脚本会在 finally 关闭自建主机，清理其临时目录。证据目录保留。

## Web 与主机

使用现有 Chrome 时将 `CHROME_PATH` 设为绝对可执行文件路径。也可先执行 `npx playwright install chromium webkit`，Linux 还需要浏览器所需的系统库。Git、OpenSSL 和 FFmpeg、ffprobe 用于对应的测试，检查报告中的跳过项。FFmpeg 需要 libx264 和 AAC 支持。顺序运行两个引擎，避免共用的 Playwright 报告被覆盖。保留每条命令退出状态。

```sh
npm run verify
CW_EVIDENCE="$CW_EVIDENCE/webkit" npm run test:webkit
```

`verify` 依次运行类型检查、主机测试、构建和 Chromium 工作台。单独复测使用 `npm run build` 后执行 `npm run test:web -- e2e/work.spec.ts`，将路径换成表中的用例。用例自建独立空间、页面和服务。每次先看输出中的失败与跳过，再打开 `$CW_EVIDENCE/web` 下的截图与下载件。遇到失败，还可查看 `test-results` 的 trace。截图不能证明原件内容。

| 入口及驱动 | 操作与观察 | 证据 |
| --- | --- | --- |
| 首页，`e2e/work.spec.ts`、`workbook.spec.ts` | 分析表格，改 E6 退款为 50，保存方法后换月选华北。旧版 2350、新版 2300、下月 3250，另一个窗口的修改需核对 | `method.png`、`recalculated.xlsx` |
| 多端修改，`e2e/edition.spec.ts`、`files.spec.ts` | 在另一窗口保存后，核对本页修改、刷新、对照、另存副本。模拟主机收到和未收到两种断线，确认不重复保存 | `edition-compare.png`、`edition-copy.png` |
| 输入框，`e2e/paste.spec.ts`、`completions.spec.ts` | 粘贴矩形表格，通过 @ 找同名原件，上传时切换任务，核对原草稿和材料 | `paste-table.png`、`mentions.png` |
| 原件面板，`e2e/office.spec.ts`、`tables.spec.ts` | 编辑并下载 Word、PowerPoint 和 Excel，按工时和单价分组汇总核对 1500 | `edited.docx`、`edited.pptx`、`edited.xlsx`、`hours.xlsx` |
| 创作，`e2e/files.spec.ts`、`poster.spec.ts`、`cut.spec.ts` | 修改标题，替换同名图片，复核 PNG 像素和 SVG 内图，下载并重开工程。短片替换素材后导出、播放、重新打开 | `shore.png`、`shore.svg`、`shore.cw.zip`、`cut.png`，主机媒体测试另存 `cut/final.mp4` |
| 手机，`e2e/connect.spec.ts`、`secure.spec.ts`、`outbox.spec.ts`、`share.spec.ts` | 在独立上下文配对，核对只读与控制、拒绝重复接收、断线补读、撤销和分享确认 | `phone.png`、`share-in.png`。真机锁屏与系统分享需单验 |
| 设置，`e2e/import.spec.ts`、`extensions.spec.ts`、`channel.spec.ts` | 核对旧版副本、方法资料、工具权限和模拟渠道的送达状态 | `import-preview.png`、`skill-folder.png`、`channel.png`、`feishu-mobile.png`、`feishu-work-mobile.png`。在回环服务上验证飞书原表与回执，手机显示 2,350.00 和可打开的工作簿。不接外部账号 |
| 编辑器与 MCP，`test/acp.test.ts`、`test/cli.test.ts`、`test/delegation.test.ts` | `node --test test/acp.test.ts test/cli.test.ts test/delegation.test.ts` 以 SDK 进程提交、继续、回读与限制范围 | 保存命令输出。编辑器应用需独立实测 |

## 协作、续办与窗口

- 先用 `node --test test/{progress,objects,review,coediting,checkpoints,research,windows,cli}.test.ts` 核对无进展收尾、逐项回执、跨轮取证、并发改稿、版本撤销、问题转交和跨端状态。工作台验收见 `e2e/autonomy.spec.ts`，检查手机的依据、待办与续办、保留人工签字的撤销。来源和版本应与主机记录一致。
- 构建后执行 `npm run test:resume`，核对 `resumption/{read,decision,issued}.json`。脚本只终止自己启动的临时主机。读操作应继续，已提的问题能从配对客户端回复，写入已发出时不重投，另查服务实际收到的次数。
- 有完整 Chromium 和 Electron 时执行 `npm run test:window`。分别核对 `window-browser`、`window-desktop` 的确认、读回截图和 `-stale` 下的阻止记录。扩展只在临时副本授予测试页访问权。测试会在首次确认时暂停该扩展自己的后台进程，验证浏览器唤醒后仍能操作原页面。Electron 的文件选择由测试代选临时 HTML。macOS 有现成辅助功能权限时可另跑 `npm run test:native`，脚本只连接自建 AppKit 测试窗口。原生权限弹窗及人工选窗另验。
- 本机已有支持工具调用的 Ollama 模型时，用新证据目录运行 `npm run test:autonomy -- ollama/<模型标识>`。可追加 `path6 path9 path12 path16 missing cycle archive coedit proof team` 选择任务。逐次保留 JSON，查看实际读取记录、服务端提交、人工签注、终点、各阶段时间和助手依据。脚本允许并自动确认的外部写入仅针对自建的临时档案服务。不要将一次试跑外推为总体通过率。使用已安装的 qwen3.8:latest 时，还可单独执行 `node scripts/test-window.mjs browser --local` 和 `node scripts/test-window.mjs desktop --local`，核对两处受控窗口读回的实际签收号。

## 按可用条件追加

- **原件复核**　在独立 Python 环境准备 openpyxl、python-docx、python-pptx，运行 `python scripts/check-office.py "$CW_EVIDENCE/web"`。PDF 表单另用 pypdf、pypdfium2 与 Pillow，执行 `python scripts/check-pdf.py "$CW_EVIDENCE/web/registration.pdf"` 并查看旁边的 PDFium 渲染图。验证分组、表单和三种原生 Office 文件见 [Office 说明](../../../docs/office.md)。
- **本地模型**　在本机现有 Ollama 有支持工具调用的模型时，执行 `node scripts/test-local-model.mjs ollama/<模型标识> --full --office --analysis --skills --poster --pdf --find`。检查 `local-model` 的逐次报告、原件和引用。只对已经安装的本地模型执行，不会安装或自动切换到付费服务。
- **全额退款**　给本地模型验收命令追加 `--amounts`，单独比对 `amounts.json` 的答复和 `amounts.xlsx` 的数字。服务类应含 2 笔，原金额 1,150 元，退款 300 元，净额 850 元。合计 4 笔，原金额 2,950 元，退款 600 元。再用 `scripts/check-workbook.py` 检查改变 E6 时每列的公式计算和缓存值。
- **真实跨端改口**　`npm run test:revisions -- ollama/<模型标识>` 连接同一台临时主机。第一份订单由电脑补发，第二份来自临时配对的控制设备。追加 `--require-workbook` 可让手机同时改为指定工作簿，并核对主机验证的版本和文件摘要。改用 `--both-workbooks` 时手机明确要求净额明细与分类统计两份工作簿。两份均应引用第二版，分类表「软件」「服务」「全部记录」三行的净额应分别为 1500、850、2350。检查 `live-revisions/result.json` 和 `result.xlsx`，两份同名源表华东金额分别为 102,468 和 2,350 元。新版哈希应出现在 A2，F9 为 2,350。记录 `fileReadyMs` 与 `totalMs`。若 `earlyReport` 为真，在 `workbook-ready.png` 应看到 4 笔与正确净额。受控的 `e2e/models.spec.ts` 在新旧稿切换和最后一段解释期间都暂停服务，检查手机重连时旧稿会折叠，原件在最后一个 token 前可打开。核对授权已撤销。用 `python scripts/check-workbook.py <工作簿路径>` 可独立复算。
- **长材料与真实接续**　构建后执行 `npm run test:reading -- ollama/<模型标识>`，用 5,000 条合成回款测试实际工具选择、配对、手机页面重载、原件定位和撤销。核对 `live-reading/result.json`、`source-desktop.png`、`source-mobile.png` 与 `receipts.csv` 的第 4,373 行。等模型时检查 `original-while-waiting.png`、`waiting-mobile.png` 的匹配来源，不要把提前定位原件当成模型首字。另用 `--find` 的大表确认需要调用读取工具才能取到答案。报告里的反馈、工具、正文时间来自浏览器 DOM 观察。手机为独立浏览器上下文，网络为本机回环。对应的无模型和错地址回归在 `e2e/find.spec.ts` 和 `e2e/readings.spec.ts`。
- **扩展**　使用 Playwright 的完整 Chromium 或设置 `CW_EXTENSION_CHROME` 指向支持加载扩展的 Chromium for Testing。`npm run test:browser` 验证选择网页表格、目标页变更、手机端回读。临时扩展增加本机测试来源权限，真实工具栏手势仍要手验。查看 `browser/clip.png`。
- **桌面**　在有图形会话的机器执行 `node node_modules/electron/install.js`，构建后运行 `npm run test:desktop`。执行 `npm run package:desktop` 后，再执行 `npm run test:desktop -- "<已打包可执行文件的绝对路径>"`。macOS 指向 .app 内的 `Contents/MacOS/CogineWork Next`。观察工作台、原生选目录、OCR、表格排版编辑、重启与独立主机存活。查看 `desktop` 或 `packaged` 的证据。独立核对 `edited.xlsx` 的 E6 为 50、F9 为 2300，重开的原版 F9 仍为 2350。确认 `notificationNavigation` 并在原生系统手验通知。测试代替系统文件选择、文件管理器展示和通知弹出。窗口隐藏时另一客户端提交两次真实跟进，收到通知后在 Electron 中触发点击，核对草稿与资料栏。`noticesFromOtherClient` 应为 2。实际系统授权、展示和发行签名需单验。

  [接入验收](../../../scripts/check-clients.mjs)直接读取「扩展」里的启动配置，使用官方 SDK 建立 MCP 与 ACP 会话。核对 `clients.png` 与 `result.json` 里的 `clients`。已有的桌面任务对两个新客户端都不可见。同一请求提交两次只生成一个 `mcp.docx`，回读应含 HL-182。打包版还需执行生成的状态命令并核对主机地址。此项不操作真实剪贴板，不更改编辑器配置。
- **自部署**　有独立的本机 Docker 引擎时，执行 `docker build -t coginework-next:local .` 和 `npm run test:container`，核对普通用户打开内置样例、配对、卷复用、回执与撤销。脚本只回收自建容器和卷，镜像保留在本机。
- **迁移**　有带依赖的旧版源码时，按[合成升级实验](../../../docs/migration.md)运行 `npm run test:upgrade`，从 `upgrade/result.json` 检查两个助手、重名文件、重复导入、恢复与分支续作。实验不用日常会话。
- **静态资源**　生命周期、容器和打包桌面测试都通过 HTTP 读取相同脚本。检查 gzip 与原始字节一致，拒绝所有编码时返回 406，直接请求旁路压缩文件应失败。容器和桌面只打包一份，务必打开 Office 编辑器再改存。
- **性能**　停止其他构建，在同一空闲设备依次执行 `npm run benchmark`、`npm run benchmark:startup`、`npm run benchmark:pairing`。核对 `performance` 下各报告的环境、样本、失败数和 P95。历史用例在 2,500 轮中打开最新 25 轮，`ui.rich` 要等表格和代码显示。历史与启动比较可用 `CW_BASELINE_DIST` 指向同一机器上保留的另一份构建，验证 100 轮交替测试，另计预热。打开 `startup.json` 检查 `raw[].assets` 里的请求数、编码和原始字节。这些合成任务运行在本机回环，不能推断旧版、物理网络或真实模型的提速。

### 核对各平台包

打包自动调用 [check-package.mjs](../../../scripts/check-package.mjs)。可以使用另一个检出目录交叉检查。在相同 Node、npm 和安装条件下从提交归档重新构建，执行 `node scripts/check-package.mjs darwin arm64 "<解压的包顶层目录>" "<重新构建的目录>"`。平台支持 darwin、linux、win32，架构为 arm64、x64。检查应用与原生绘图库的二进制架构、运行时依赖声明、CLI、当前源文件对应的所有 Node 产物、Web 与示例。Mac 主机还检查本机 ad-hoc 签名。多端应有相同的 `contentSha256`，它只覆盖构建产物和样例。分发包另算 SHA-256。

在 Apple 芯片上以 Rosetta 测试 x64 包时，可为独立兼容性运行设置 `CW_ROSETTA_TEST=1`。脚本核对真正的 Electron 进程架构。首次启动和 Wasm 可能耗时很长，此选项仅放宽测试等待时间。记录 `translated` 和先前失败的检查，不把结果算作原生 Intel 验收。

### Linux 桌面包

没有 Linux 图形桌面时，用匹配目标架构的 Docker 引擎和 Xvfb 交叉检查真实打包文件。以下示例对应 ARM64，在 x86-64 上将应用架构和目录后缀改为 `x64`，Docker 平台改为 `linux/amd64`。证据目录须允许容器内的普通用户 node 写入。容器断网运行，目标只读。核验 `packaged/result.json` 的平台、架构、编辑结果和重启记录。仿真环境须单独标明，不能替代显卡、输入法和系统文件对话框验收。

```sh
npm run package:desktop -- --platform linux --arch arm64
docker build --platform linux/arm64 -f scripts/test-linux.Dockerfile -t cw-linux-check .
mkdir -p "$CW_EVIDENCE/linux"
docker run --rm --network none --init --shm-size=1g \
  -v "$PWD/release/CogineWork Next-linux-arm64:/target:ro" \
  -v "$CW_EVIDENCE/linux:/evidence" cw-linux-check
```

### 手工检查

手验时另建 `cw_tmp=$(mktemp -d)` 数据目录，执行 `node dist/host/main.js serve --home "$cw_tmp" --port 0`，打开打印的地址，按[试用步骤](../../../README.zh-CN.md)核对。退出时 Ctrl+C，确认本次目录的 `endpoint.json` 消失。只移除本次新建的临时目录，先保留需要的证据。报告注明提交、环境、命令、退出码、通过及跳过项、原件路径和实机覆盖缺口。

## 可选的跨网络验证

需要 Docker、OpenSSL 和与 Docker 架构匹配的 Linux frp v0.72.1 两个程序。按[转发演练](../../../docs/relay.md#本地重演)从当前提交构建后执行 `npm run test:relay -- coginework-next:local /path/to/frp-directory`。核对 `relay/result.json` 中网络数为 2，映射到主机的端口数为 0，无法直连，检查入口能回到本主机，重启转发机后只有一轮且净额 2350，暂停和撤销均阻止读取。记录这次恢复时间，不将单次内网耗时当作公网承诺。
