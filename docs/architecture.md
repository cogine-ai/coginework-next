# CogineWork Next 的运行架构

[English overview](architecture.en.md) · [中文首页](../README.zh-CN.md)

**一台主机保存工作，一份协议服务所有入口。** 用户可以在浏览器发起一份报告，关掉页面后用手机回答问题，再到电脑上改表格。只要主机在线，这三次操作指向同一条任务。选择本机工具或语言模型会改变执行方式，成果的版本、来源和交付规则始终一致。

当前是个人空间的模块化单体。一个 Node 进程可以独立运行。原生窗口、计算密集型解析、外部工具、会修改全局状态的 SDK 和远程入口使用独立边界。下图中的方框表示职责，同色系的职责不要求分别部署。

```mermaid
flowchart TB
    desktop["桌面壳<br/>Electron + 窄 IPC"] --> ui["React 工作台<br/>桌面 · Web · 手机 PWA"]
    browser["浏览器扩展 · 系统分享"] --> ui
    ui -->|本机 HTTP| api
    ui -->|配对设备| connect["内置 Connect<br/>直连 · 网关 · 可选自建转发"]
    connect --> api["命令、查询、原件、事件<br/>Client · HTTP · SSE"]
    cmd["CLI · 对外 MCP · ACP"] -->|本机或限定委托| api
    chat["Telegram webhook"] --> channel["渠道适配<br/>入口去重 · 送达核对"]
    api --> work["Work<br/>任务 · 轮次 · 队列 · 决定"]
    lark["飞书 SDK · Worker<br/>长连接 · 私聊引用"] --> channel
    channel --> work
    timer["工作计划 · 文件监控"] --> work
    work --> db[("work.sqlite<br/>状态 · 回执 · 索引")]
    work --> runner["执行入口"]
    runner --> local["确定性命令"]
    runner --> pi["Pi Durable<br/>分支 · 请求 · 信号 · 压缩"]
    pi --> runtime[("runtime.sqlite")]
    pi --> model["pi-ai<br/>本地或外部模型"]
    pi --> tools["按需能力<br/>技能 · MCP 客户端 · Pi 工具"]
    local --> files["资料 · 分析 · 文档 · 画布 · 影片"]
    tools --> files
    files --> blobs[("按内容存放的原件")]
    files --> db
    db -->|提交后通知| api
    db -->|待送达| channel
```

## 工作怎样穿过这些边界

1. **准备**　[客户端](../src/protocol/client.ts)读取主机、空间、代次和可用能力。草稿属于当前任务与标签页。上传得到不可变引用，来自工作目录的材料还带来源根和相对路径。发送前核对外部变更。浏览器在请求前保存待确认命令及其原编号。
2. **接收**　[协议](../src/protocol/commands.ts)校验输入，身份由连接赋予。[Store](../src/host/store.ts) 用主机、空间、代次、调用者和命令编号定位回执，用内容摘要防止复用编号偷偷改要求。领域变更、索引与回执在一次本地事务中提交。重试先查原回执。未送达的撤回会留下记录，使迟到的原请求失效。
3. **排队和执行**　[Work](../src/host/work.ts) 每个任务只激活一轮，最多保留 16 条等待消息。编辑队列保留原编号，改口则指向活动轮的尝试和修订号。任务间独立推进。明确的本地命令走[固定逻辑](../src/host/runtime/local.ts)，需要判断的任务进入[同一个 Pi Harness](../src/host/runtime/pi.ts)。助手、方法、模型和能力选择有可核对的记录。
4. **恢复**　两份 SQLite 各有写入职责。工作库记用户的决定，Pi 库记模型执行和待答信号。两库之间没有分布式事务。以任务、轮次和尝试为稳定提交键，启动时对齐活动工作与 Pi 已接收的请求。关窗不取消独立主机的运行，明确停止会终止对应尝试。旧尝试迟到的结果不能覆盖新尝试。待答卡由[执行钩子](../src/host/runtime/hooks.ts)和工作状态共同恢复。
5. **交付**　原件先写入内容仓库，成果版本再指向原件。需要指定交付物时，[校验器](../src/host/files/verify.ts)逐一检查本次尝试和当前修订下每个符合要求的成果，取各自最后一次生成的版本。需要来源的工作簿和 PDF 还要校验原始文件，同一来源在这轮核对中只读取一次。全部通过后在同一事务中保存核对结果。没有匹配的成果时可要求模型补救一次。拒绝或结果不明的动作不能靠补救绕过。外部写文件和渠道送达分别有回执。对方可能已收到却未回执时，由用户核对。
6. **呈现**　[查询](../src/host/queries.ts)默认返回最近 25 轮与等待队列。按编号能直接取回更早的原话和对应成果。持久变化推进游标。当前任务的[文字流](../src/host/stream.ts)按偏移合并并推送，切换或断线后以完整状态衔接。发现偏移不连续就重取。旧客户端仍可接收完整替换。编辑器、富文本和大字体按需加载。

## 长任务、协作与交付

- [接续](../src/host/continuation.ts)把明确的续办关联到前一轮。主机在激活时核对原始要求、变更和未完成项。[复核](../src/host/runtime/evidence.ts)最多追溯 16 个前序轮次，检查被替换的版本、原件可用性和线索顺序。超过覆盖范围会标明限制。
- [检索](../src/host/runtime/retrieval.ts)按模型轮次预算和连续没有新结果的批次收尾。只读助手是同一主机上的[独立任务](../src/host/runtime/research.ts)，由 Pi 等待结果。主任务转交问题、汇总和发起写操作。重新派发时以当前尝试和最新要求为准。
- [协作改稿](../src/host/files/coediting.ts)按实际读过的版本合并，成果撤销追加新版本。[目录比较](../src/host/files/intervals.ts)保存本轮前后的有限快照，仅报告期间变化，不能据此认定作者。
- [对象身份](../src/host/extensions/operations.ts)用于绑定提交条件、依赖和回执。[交付状态](../src/protocol/outcome.ts)将已回复、已交付、待验收、未发项和未决操作分别传给工作台、通知和外部客户端。主机重启先对照当前任务、尝试和已发动作，再由运行时恢复。
- [窗口连接](../src/host/windows.ts)仅在选中的本机客户端在线时有效。扩展或桌面进程执行固定动作并提供回读。不能恢复的窗口会话须重新连接，已发出的动作保留核对记录。

## 哪些设计经过了取舍

| 原则 | 已落到代码的决定 | 检查方法 |
| --- | --- | --- |
| 从数据结构出发 | 任务、轮次、尝试、修订、审批、效果、成果版本分别编号。一个文件可以来自多个轮次，同名文件可以有不同来源 | [来源与版本](../test/delivery.test.ts) · [分支](../test/work.test.ts) |
| 让操作幂等 | 同一命令重试复用结果。断线先查接受情况。渠道重试和运行重试各自独立 | [发件箱](../e2e/outbox.spec.ts) · [渠道](../test/channel.test.ts) |
| 明确边界 | 只有主机持有目录、密钥和执行能力。协议用运行时校验。MCP 与 ACP 入口按委托范围查询 | [委托](../test/delegation.test.ts) · [配对](../test/connect.test.ts) |
| 控制上下文 | 只提供当前任务需要的工具，技能参考资料按文件和版本读取，大结果作为可回查的资料保存 | [压缩与召回](../test/compaction.test.ts) · [MCP 输出](../test/observations.test.ts) |
| 体验优先 | 明确命令直接运行，没有强制规划步骤。正在输入的新内容独立于正在提交的消息。运行途中允许改口和回答 | [输入和复用](../e2e/work.spec.ts) · [多问题](../e2e/questions.spec.ts) |
| 分步验证用户可见结果 | 合成边界测试和真正的模型、下载文件、启动包分别验证。测量先报告条件与失败数 | [验收手册](../.agents/skills/verify-coginework/SKILL.md) |

### 启动和传输开销

- `cw help` 在解析命令后直接返回。普通 CLI 通过已启动主机的端点发请求。只有 `serve` 加载运行环境，MCP 和文件解析在需要时进入。浏览器先加载输入和任务视图，编辑器与导出能力按操作加载。
- 构建时压缩值得压缩的带版本静态资源。普通 Web 构建保留原文件和 gzip，以支持静态托管。桌面包和主机镜像仅保留其中一份。[HTTP 层](../src/host/http.ts)按 [RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#name-accept-encoding) 选择编码，必要时流式解压，缓存区分 `Accept-Encoding`。用户文件、接口和事件流独立处理。
- [启动基准](../scripts/benchmark-startup.mjs)单独记录进程就绪、输入框实际可写、第一条本地回复和 CLI 耗时。使用新目录与新的浏览器上下文，系统文件缓存和 Chrome 进程保持温热。比较传输量时统计同轮已加载的脚本与样式响应体。桌面冷启动、模型思考、首次打开 Office 和公网延迟各自测量。

- 点击任务会立即起读列表与末页。后台变化仍在短时间内合并。前一轮请求结束时只可释放自己的控制器，防止连续切换后覆盖新任务。[从点击到表格与代码可见的基准](../scripts/benchmark.mjs)包含数据传输、渲染与浏览器帧等待。

### 桌面包和其他应用

[打包](../scripts/package.mjs)只从当前 TypeScript 源码对应的输出收集主机、桌面和协议文件，Web 使用本次构建的压缩资源。Chromium 扩展内采用固定 ZIP 时间，以便独立比对。桌面包与 Docker 使用[同一依赖裁剪逻辑](../scripts/compact-runtime.mjs)。OCR 保留通用及 LSTM 两组 CPU 模块，避免某种处理器下才出现缺失。

[桌面接入](integrations.md#从桌面包接入)由主进程提供安装位置和当前数据目录。MCP、ACP 和终端共用主机的 CLI 入口。运行时和应用随包一同安装。每个协议以明确的应用标识建立自己的委托范围。生成的参数不含主机密钥，不改写外部客户端设置。

### 一次生成对应哪份要求

Pi 要求在一次请求内冻结。主机在 `beforeRequest` 读取 Pi 记下的本轮修订，将临时流绑定到这次生成。只有任务、轮次、执行次数、要求版本和已有文本长度全部相符时，[增量](../src/protocol/live.ts)才可拼接。版本变化、保存重试和重新连接直接发完整快照。断线后可以从主机重新取当前画面，结束后以保存的轮次和原件为准。

回答中的表格和代码可在生成时阅读。[分块](../web/markdown-stream.ts)依据词法分析器给出的空白块与原文核对，保留最后两块重新解析。引用定义、HTML、文本替换和最终定稿都会完整解析。执行结果独立到达。汇总表保存时把该版行数和净额一并提交，解释还在生成也可核对原件。

### 失败时以谁的状态为准

| 观察到的问题 | 权威记录和动作 |
| --- | --- |
| 浏览器未看到接收成功 | 按主机和命令编号问主机。接收则显示原工作，撤回则恢复草稿。状态不明时保留命令 |
| 本机 Qwen 在流中报工具标签错配 | [适配器](../src/host/runtime/ollama.ts)只识别 Ollama 明确的标签解析错误。在没有确认、写入或第三方工具调用的前提下，由 Pi 在原生成的重试额度内再试一次。重建时保留同一版输入，工具仍需通过当前修订检查。[回归](../test/model-recovery.test.ts)覆盖重启、停止、等待中改口、重复失败和已生成文件 |
| 主机在接收后、Pi 接收前退出 | 工作库仍有活动轮次。恢复时查 Pi 提交记录，缺少才补交 |
| 模型已完成，主机提交失败 | [运行时](../src/host/runtime/index.ts)保留这轮结果，按 250 毫秒至 15 秒的退避间隔重试本地事务。工作台提示未保存，后续消息保留在队列。退出再打开可从 Pi 日志取已提交的回答。[故障测试](../test/commit.test.ts)模拟的是最后一次主机写入回滚 |
| 等待回答期间换设备 | 按轮次、尝试、问题编号与版本回答。迟到的回答会得到冲突 |
| 正在调用外部写工具时退出 | 已发出的效果进入核对，禁止把模型恢复当作外部操作可重复的依据 |
| 文件已生成，渠道没有回执 | 保留原版本和目标。只核对或补发该次投递 |
| 两端同时改笔记或海报 | [编辑草稿](../web/state/edition.ts)按主机、空间、代次、设备、成果和版本分开。主机只接纳匹配的版本或显式副本。海报可合并不冲突的图层属性。保存结果未知时，先核对原编号并封住未到达的请求 |
| 两端同时改一张表 | 按成果和基础版检查。订单调整可核对后重新应用，Office 可以另存，短片对独立字段做合并 |
| 一份目录恢复到新主机 | 更换身份和代次，移除旧能力绑定，暂停计划。恢复步骤见[迁移](migration.md) |

这套设计仍有物理上限。当前主机的本地事务使用同步 SQLite，解析与渲染可放到 Worker 或子进程。大批导入、同步校验和繁重扩展仍可能占用事件循环。一个目录只允许一个写入主机。大规模多租户、中心排队和多活复制都需要重新评估写入边界。

### 跨端结果与中断后的边界

- [交付判定](../src/protocol/outcome.ts)把执行记录、文件回执和未办事项汇入工作任务。列表、通知、渠道和外部客户端共享这些字段。工作台用完成游标区分新结果和普通刷新。
- [原件确认](../src/host/files/original.ts)以工作目录快照、当前磁盘版本和改稿做三方合并。写前持久化结果和原内容，原子替换后重新读回。进程中断时用路径内容及暂存文件标识恢复状态。只匹配内容而不能确认写入来源时，不提供覆盖式撤销。
- [成组写回与撤回](../src/host/files/reversals.ts)定位实际写过的文件，成员与差异绑定。写入前统一检查，写后逐一读验。若进程中断，[落盘记录](../src/host/files/publications.ts)帮助主机区分完整交付、仍能恢复的本组写入与外部修改。跨文件没有原子提交保证。
- [续办](../src/host/follow-ups.ts)保留未查回的对象和可重建的只读查询。[恢复处理](../src/host/extensions/recovery.ts)按事件排队，最多并行四笔，重新核对工具契约和当前连接。新的服务通知不能直接替代结果。
- [原文查找](../src/host/files/workspace-search.ts)、[只读委派](../src/host/runtime/research.ts)和[独立复核](../src/host/runtime/review.ts)传递带版本的资料和覆盖范围。复核结果返回时再次核对原路径。写操作是否成功由操作回执和实际查验决定。
- [设备确认范围](../src/protocol/decisions.ts)供通知和请求卡判断下一步。主机执行命令前复查设备状态、权限版本和请求版本。[技能入口](../src/host/extensions/skill-program.ts)只接受当前选定包、当前输入和主机逐次批准的参数。

### 让模型按结果继续工作

Pi 负责选择工具、理解材料和调整下一步。主机通过已有的工具与运行时钩子捕获真实结果。文件、表格、问题、外部动作都沿用同一个任务和轮次。客户端从任务状态决定当前能做的事。

- [条件交付](../src/host/files/prerequisites.ts)在用户要求、选定方法或试用说明中识别明确的出件前提。Agent 在 `check_delivery` 提交读过的来源、标识与条件。主机按同一条记录核对，记录材料版本，实际保存时重验。识别范围有限，不能把自然语言当作形式化约束。
- [原文保存](../src/host/files/expectations.ts)把用户明确要求整体照录的单段内容摘要放在对应的交付目标上。对照实际写入的字节和读取版本，两次都要匹配。指令里的引文可以含有命令语气，判定复制要求时排除引文内容。
- [材料变更](../src/host/runtime/changes.ts)在 `compare_states` 中区分原定、先前覆盖和新增覆盖。覆盖有两个方向，替换时回到原定再应用新指令，补充时从上轮有效值继续。表格按唯一列比对，分类依据仍需模型解释，旧答复没有原件的效力。
- [目录原件](../src/host/files/original-target.ts)按任务、目录标识和相对路径跟踪。[指定成果](../src/host/files/expectations.ts)记录文件名、目标版本和程序要求。改口后按新修订验收，中途插问也能查到其他文件各自的进度。
- [材料引用](../src/host/files/inputs.ts)区分当前目录、已指定快照和比较所需的历史版。[恢复](../src/host/runtime/refresh.ts)在下一次模型请求前替换过期摘录。审批过的程序仍使用获批的输入版本。
- [逐项判断](../src/host/runtime/judgments.ts)把语义归类或阈值及例外写成记录。[清单](../src/protocol/judgments.ts)从同一份记录生成数量、金额和双向差异。需要另交文件时，清单不能代替那个文件。
- [目录约定](../src/host/project-context.ts)和[有范围的偏好](../src/host/preferences.ts)随当前请求提供给模型。任务、目录、期限和版本决定哪些偏好生效，获准保存后才写入助手资料。
- [拟更新的方法](../src/host/method-changes.ts)从本任务实际使用的版本取得标识和基线，试用读取当次提案。试用任务不替原任务做决定。确认更新走原有版本检查，也可另存独立副本。
- [工具选择](../src/host/runtime/pi.ts)按任务和材料提供起始工具，单页改稿尽量保持定义和次序。正文中的真实算式、数字与脚本、样式分开处理。助手可用 `more_tools` 主动取用计算能力。模型缓存取决于供应端，调用次数本身无法衡量等待时间。
- [重复失败](../src/host/runtime/stalls.ts)按本轮要求、已读输入、参数和失败原因识别。受支持的工具在相同条件下失败两次后会收到改变做法的反馈。[计划](../src/host/schedules.ts)单独结算每次触发，只有对应轮次成功完成才推进已处理版本。

### 哪些信息可作为完成依据

Pi 的一次输入可以跨越多次工具执行和等待。宿主在改变事实的边界提供可读回的记录。普通问答可以直接结束，无需先创建计划、执行清单或额外调用模型。

- [用户答复与批注](../src/host/runtime/records.ts)保存人的原话、所指版本和处理进度。模型写的选项说明保留在问题上。独立复核从关联的轮次和实际接触的成果建立证据，另行检查复核期间版本是否改变。
- [等待与继续](../src/host/runtime/preparation.ts)沿用 Pi Durable 的当前输入和子任务信号。回答到达时让依赖它的工作继续，等待期间可执行的工具由主机限制。只读查证可按需委派，子任务不再递归。
- [独立草稿](../src/host/files/prepared.ts)附在同一个待答问题上，保留每份的名称、来源、版本和复查结果。持久化由原有成果写入负责。答复前的草稿不作为最终交付，改口或答复到达后仍在途的写入会再次核对。交付还需要凭据时，只有用户分别点名且范围明确的独立准备稿可以先写，工具声明不能自行缩小约束。答复后可以逐份核验这些准备稿，正式文件仍保留自己的待办，待补件后再出具交付回执。
- [计算](../src/host/runtime/computations.ts)把算式、原文与文件位置分开记录。只有绑定到交付物的检查才能验证对应字段。[MCP 核对](../src/host/extensions/checks.ts)用本轮读到的对象、版本与批准参数判断，读取和提交属于不同事实。
- [互动试用](../src/host/page-trials.ts)借用打开任务的可控客户端，并将反馈记到成果版本上。[个人进度](../src/host/files/page-progress.ts)按读者、成果和版本分别写入，使用修订号检查并发。试用临时状态不进入个人进度，个人进度也不进入模型上下文。
- [版本间接续](../src/host/files/page-source.ts)只看同一读者、同一成果最近保存的版本。只读请求返回候选，接续操作核对版本和进度修订号。比较固定存储键、标注和启动行为，脚本变化时按需用 Acorn 静态解析。无法确认兼容时先让读者选择。清空记录也有版本，旧记录不会再次填回。

## 27 项职责的代码位置

保留提案的编号以便逐项验收。每一行指向现有实现。标注的缺口仍需独立交付或做取舍。

| 编号 | 运行中的职责 | 验收入口或边界 |
| --- | --- | --- |
| M01 | [命令与查询](../src/protocol/commands.ts) · [主机 API](../src/host/api.ts) | 协议 1，支持回执核对、撤回和定向查询 |
| M02 | [工作台](../web/App.tsx) · [编辑消息](../web/Composer.tsx) | 选字、粘贴、附件、队列、方法、停留位置 |
| M03 | [原生窗口](../src/desktop/main.ts) · [进程管理](../src/desktop/backend.ts) | 原生目录和启动生命周期。跨平台包分开验收 |
| M04 | [命令行](../src/host/main.ts) · [编辑器](../src/host/acp/) | stdio ACP，保留编辑器自己的会话范围 |
| M05 | [任务和分支](../src/host/branches.ts) | 从指定轮次分叉、编辑重跑和侧聊，独立保留文件指向 |
| M06 | [工作状态](../src/host/work.ts) | 分开管理队列、当前改口、暂停、停止与重试 |
| M07 | [目标](../src/host/goals.ts) | 自动继续次数与用量复核，人工验收。尚无任意并行子 Agent |
| M08 | [计划](../src/host/schedules.ts) | 一次、周期、文件变化、提醒和指定投递 |
| M09 | [执行入口](../src/host/runtime/index.ts) · [Pi Durable](../src/host/runtime/pi.ts) | 单 Harness 与分支、信号和恢复 |
| M10 | [目录](../src/host/runtime/models.ts) · [计量](../src/host/usage.ts) | 本地与外部模型、上下文窗口、按轮记录用量 |
| M11 | [上下文与召回](../src/host/runtime/capabilities.ts) | 任务原话、助手偏好、临时修订与带来源的资料 |
| M12 | [助手](../src/host/agents.ts) · [技能](../src/host/extensions/skills.ts) | 专属方法版本、偏好历史、可选择的技能文件 |
| M13 | [问题](../src/host/questions.ts) · [执行钩子](../src/host/runtime/hooks.ts) | 多个问题、单次批准、拒绝与失效 |
| M14 | [动作](../src/host/files/actions.ts) · [保存到目录](../src/host/files/publications.ts) | 同一作用只登记一次，外部结果可核对 |
| M15 | [工作资料](../src/host/files/resources.ts) · [Git](../src/host/files/git.ts) | 多根快照、同名核对和暂存区差异，Git 查看不改工作区 |
| M16 | [扩展](../src/host/extensions/) | MCP 客户端、显式加载的可信 Pi 工具、技能引用和需逐次确认的脚本 |
| M17 | [空间与身份](../src/host/store.ts) · [委托](../src/host/delegation.ts) | 一目录一空间。多个目录需独立进程和端口 |
| M18 | [事务](../src/host/store.ts) · [恢复测试](../test/recovery.test.ts) | 单写入者、WAL、进程异常后的核对 |
| M19 | [检索](../src/host/search.ts) · [视图](../src/host/queries.ts) | 字面检索，中文短词与长词走不同路径。离线重建索引 |
| M20 | [成果](../src/host/files/artifacts.ts) · [Office 和 PDF](office.md) | 可预览、编辑、批注、复算和下载的版本 |
| M21 | [画布](../web/CanvasEditor.tsx) · [短片](../web/CutEditor.tsx) | 保存工程、局部编辑、导出、重开。复用工作执行内核 |
| M22 | [渠道](../src/host/channels.ts) · [外部事项](../src/host/references.ts) | [飞书](../src/host/channel/feishu.ts)和 Telegram 共用会话、排队、追问与成果回传，公开 GitHub 事项手动更新 |
| M23 | [Connect](../src/host/connect.ts) · [操作手册](connect.md) | 一次性配对、确认、暂停、撤销、设备角色、[入口诊断与自建转发](relay.md) |
| M24 | [迁移与恢复](migration.md) · [诊断](../src/host/diagnostics.ts) | ZIP 和目录副本、便携备份、执行记录、用量 |
| M25 | [对外 MCP](../src/host/outbound-mcp.ts) | 由外部 Agent 提交、查询和取回成果 |
| M26 | [浏览器扩展](../src/browser/) | 从选中的现有页面取回原文或表格，需主动选择。没有通用桌面接管 |
| M27 | [移动分享](../web/sharing/) · [待确认命令](../web/state/outbox.ts) | 响应式 Web、PWA、相机和分享。能力取决于设备与浏览器 |

## 旧版 35 项能力怎样处理

「保留」指保留工作方式和数据语义。可导入的旧资产仅限[迁移说明](migration.md)列明的范围。下表中尚未纳入的能力也不暗示已经安排发布日期。

| 旧版范围 | 当前落点 |
| --- | --- |
| F01 资料根和配置 | 独立应用目录，原文件另行绑定，凭据重新配置 |
| F02 提交和中断 · F03 对话 · F04 AgentScope UI | 独立的 React 输入、状态订阅与结果面板，移除 AgentScope 补丁 |
| F05 关联与分支 · F06 会话 | 以可见历史和固定轮次为锚。旧的 Python 运行对象仅从可读投影迁入 |
| F07 模型和用量 · F08 本地推理 | 模型目录与用量内置。Ollama 等推理服务独立安装，尚无统一 OAuth 登录 |
| F09 上下文 · F10 记忆学习 | Pi 压缩与历史读取，偏好可修订，方法带版本。可从已交付的工作簿[提取计算口径](office.md#换表复算)，保留专属技能 |
| F11 目标与预算 · F12 自动化 | 有界继续、人工验收、一次和周期计划、变更触发。子工作并行另评估 |
| F13 交互保护 | 回答问题和动作许可分开。工具凭据由主机专门配置，不提供通用聊天密钥输入 |
| F14 多目录 · F15 Git · F16 预览 | 可核实的资料、差异与可编辑原件。支持独立 HTML 成果与个人进度。终端、语言服务和需要网络的应用暂缓 |
| F17 检索 · F18 CLI、TUI、ACP | 末页、精确原话、检索重建、CLI 与 ACP。未迁旧终端界面 |
| F19 助手与技能 · F20 MCP 与插件 | 手动选择技能、MCP、Pi Durable 工具。暂无市场和传统 Pi TUI 兼容桥 |
| F21 Office 脚本 | TypeScript 排版、编辑与可核对的 PDF 表单填写，Python 仅作独立验证选项 |
| F22 桌面 · F23 旧壳 | Electron 和独立主机，移除 Tauri 及 Python 启动链。分发、通知和更新单独验收 |
| F24 设备操作 | 先接浏览器取材。语音、桌宠和通用电脑操作保留扩展空间 |
| F25 创作 · F26 独立循环 · F27 媒体 | 工程格式与编辑保留，单一 Pi 内核。可选 FFmpeg。商业素材服务暂缓 |
| F28 渠道 · F29 外部事项 | 已覆盖飞书私聊及群聊、Telegram 和公开事项。邮件、语音、私有 CogineX 双向同步需独立适配器 |
| F30 组织 · F31 远程 | 个人主机与内置 Connect。企业资源和组织权限另行评估 |
| F32 备份与迁移 · F33 诊断 | 只读预演、便携恢复、逐轮执行记录。旧版完整运行状态不承诺往返 |
| F34 商业服务 · F35 集群管理 | 不纳入个人试用版本 |

## 三份对照代码影响了哪些决定

以下记录设计对照及其影响。CogineWork 是原项目，T3 Code 和 OpenCode 的链接指向阅读过的公开版本。运行和测试不依赖这些仓库。实际使用的第三方组件见[来源说明](sources.md)。

| 可核实的行为 | 对照位置 | 采用的方式 |
| --- | --- | --- |
| 首发、编辑排队、长粘贴 | CogineWork 首发快照、草稿队列与粘贴分流 · [T3 补全](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/packages/shared/src/composerTrigger.ts) · [OpenCode 收件箱](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/session/inbox.ts) | 发送快照、可编辑队列和当前修订各自管理。异步上传按草稿归属 |
| 流式回答 | [T3 已稳定的文本块](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/web/src/components/chat/markdownStreamBlocks.ts) · [OpenCode Markdown 解析](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/ui/src/context/marked-parser.tsx) | 词法边界、[逐前缀与全文比对](../test/markdown.test.ts)、[回放中途改稿及查看宽表](../e2e/stream.spec.ts)。原始 HTML 按文字处理，图片仅展示描述 |
| 连续改口 | CogineWork 指令逐条确认、[T3 恢复时按次序补齐指令](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/server/src/orchestration-v2/restartSteerPrompt.ts)、[OpenCode 的会话收件箱](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/session/session.ts) | [补充按轮次累积](../src/protocol/revisions.ts)。Pi 的单次生成只看到发起时确认过的前缀。新要求到达时，旧响应只能确认此前的指令。重试沿用补充，普通下一轮不重注入。临时附件可以从原轮回看，进入分支也不自动加入任务资料库 |
| 运行恢复与流式文字 | CogineWork 中断恢复 · [T3 恢复](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts) · [OpenCode 流](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/session/runner/live-text.ts) | 运行的归属、部分显示和已交付的回复分别校验。执行恢复交给 Pi |
| 切助手和点通知 | CogineWork 助手切换与通知、[T3 待答请求标识](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/web/src/components/ThreadNotificationCoordinator.logic.ts)、[OpenCode 会话提醒](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/tui/src/feature-plugins/system/notifications.ts) | 先按助手过滤再分页。跨助手[活动列表](../src/host/activity.ts)直接查当前任务的部分索引。[桌面提醒](../web/state/notifications.ts)按请求去重，窗口就绪后接收跳转任务，保留草稿 |
| 编辑中断与版本冲突 | CogineWork 草稿管理、[T3 基线判定](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/web/src/components/workflows/WorkflowDefinitionEditor.logic.ts)、[OpenCode 标签页草稿](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/tui/src/component/prompt/draft-stash.ts) | [预览、编辑和比较分开](../web/documents/)。区分并发保存和回执遗失。Web Worker 比较两版，避免在输入线程算差异 |
| 换端、配对与应用启动 | [T3 一次性邀请](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/server/src/persistence/AuthPairingLinks.ts) · [移动端发件箱](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/mobile/src/state/threadOutboxDelivery.ts) · [OpenCode 桌面](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/desktop/ARCHITECTURE.md) | 桌面可连接独立主机。设备连接属于主机，未确认的请求能再次核对 |
| MCP、技能和编辑器 | [OpenCode MCP](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/mcp/client.ts) · [技能](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/skill.ts) · [ACP](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/cli/src/acp/prompt.ts) | 分开处理工具调用、外部应用委托与编辑器文件读取 |
| 长材料定位 | CogineWork 材料搜索与分段读取 · [OpenCode 读取上限](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/tool/read-filesystem.ts) · [T3 查找导航](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/web/src/components/preview/PreviewFindBar.tsx) | 用[同一读取接口](office.md#定位原文)定位不可变版本。工具输出携带位置，界面重开原件并标出匹配，避免从回答猜行号 |
| 可执行的方法 | CogineWork 方法归属和证据 · [OpenCode 命令参数](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/plugin/command.ts) | 主机核实助手、成果版本及生成它的那次执行。可复用参数和本次新输入分开，固定计算无需额外模型调用 |
| 聊天和原件 | CogineWork 飞书引用与附件下载 | [入口](../src/host/channel/inbox.ts)在一次事务中记下消息、任务和投递目标。按运行需要下载引用，主机接管原件。飞书 SDK 在[独立线程](../src/host/channel/feishu-worker.ts)运行，隔开它对 Protobuf 的全局设置。[投递](../src/host/channel/dispatch.ts)按会话串行，两种渠道可分别启用文件回传 |
| 跨版本接续 | CogineWork 对话存储和备份 | 旧版写出检查点和增量记录，Next 导入、备份、恢复后独立续做。[复验步骤](migration.md#用旧版真实导出器复验) |
| 旧数据和交付 | CogineWork 历史、附件和工程恢复 | 优先恢复可见记录与可证明来源的附件。工程独立保存，手工修改可继续 |

结合原项目的迭代记录，还增加了以下独立回归。

- 旧版模型接口对异常片段的处理、[OpenCode 对无效工具输入的终止](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/core/src/session/runner/publish-stream-event.ts)和 [T3 恢复时区分已发与未发请求](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts)，共同约束了模型流异常时的处理。工作台不会拼补半个调用并猜测参数。升级 Pi 时需重跑本机错误分类测试，Pi 1.10 按提供方的停止消息分类。
- 旧版运行记录与 [T3 的工作轨迹](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/web/src/components/chat/TimelineWorkGroupRows.tsx)、[OpenCode 的会话状态](https://github.com/anomalyco/opencode/blob/20461dfee7c47a8dd7526cfffeafeb9ac47a4ad4/packages/tui/src/routes/session/index.tsx)影响了计时与中止行为。界面计的是 Pi 发起生成后的等待，无法据此判断供应商收到几次 HTTP 请求。[中止恢复](../test/partial.test.ts)以已保存的内容为准。
- 旧版配对流程与 [T3 设备审批](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/web/src/components/settings/ConnectDeviceApprovalSettings.tsx)影响了设备核对。名称可以重复，设备动作带上本次配对的标识。其他历史案例对应选择器关闭、原件晚到和写入结果不确定时的处理。
- [T3 的设备检查](https://github.com/pingdotgg/t3code/blob/3334902019239a5b98e87d7b7879de8e6ea2d690/apps/web/src/components/settings/deviceHostConnectionChecks.ts)区分探测目标和状态。这里点「检查入口」仅从主机探测当前地址。配置正确时，处理这次探测的应当是同一主机的设备端。转发进程无需接入账号或工作队列。
- 旧版 PDF 表单曾出现填写问题。这里让[手工保存](../src/host/files/edit-document.ts)和 Agent 共用[读取与回读校验](../src/host/files/pdf.ts)。用户可在没有 Python 的机器上继续编辑。

## 演进顺序与退出条件

| 关口 | 可以试的范围 | 升级为下一层承诺前需要的证据 |
| --- | --- | --- |
| R0 存储与接续 | 独占写入、回执、重启恢复、索引、导入与备份 | 用授权的旧版副本核对数量、缺件、助手归属与回退。保留合成样本做回归 |
| R1 一次做成 | 独立 Web、桌面、真实本地模型、工具、文件、手工编辑 | 在目标机用常见资料检查可读性、计算及编辑质量。云模型按使用的服务单独验收 |
| R2 下次复用 | 方法、技能引用、目标、计划、创作工程 | 同一方法换资料仍正确，重复触发不重做，创作能带走且可局部修改。持续使用价值需实际试用 |
| R3 多端工作 | 配对、手机 Web、PWA 分享、浏览器、渠道、CLI、ACP、MCP、自部署 | 三桌面各自实机运行，iOS 与 Android 锁屏切网、拍摄与原生分享，真实机器人和编辑器分别验收 |
| R4 有依据再扩展 | 可选个人转发已在无法直连的两张 Docker 网络中验证 | 公网与多种移动网络切换仍待实测。原生 App 按系统能力缺口决定。已支持同主机并行只读查证。跨主机委派需要另行验证质量、等待时间和成本 |

新增能力先选最小接入点。操作说明可用[带资料的 Skill](extensions.md)，已有独立工具用 MCP，可信进程内能力用 Pi 工具。只有需要持久工作状态的新行为才增加协议命令、主机处理与恢复测试。新编辑器保存有版本的工程，沿用资料和成果接口。协议与工程格式变化要继续读取旧样例，同时明确旧客户端如何处理未知能力。
