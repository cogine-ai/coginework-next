# 从其他应用使用 CogineWork

打开桌面端，或在源码目录运行 `npm run build` 和 `npm start`。命令行、MCP 与编辑器都读取数据目录里正在运行的主机地址。

## 从桌面包接入

1. 将应用放在准备长期使用的位置。打开「扩展 → 从其他应用使用工作台」，选择 MCP、ACP 或命令行。界面会根据实际安装位置和当前数据目录填写配置。移动应用、切换目录后重新复制。
2. MCP 或 ACP 要为接入应用填写固定标识。每个协议单独记录应用和任务。MCP 配置可合入支持 `mcpServers` 的本机客户端，ACP 提供单个 Agent 的启动参数。客户端格式不同的，分别填写程序、参数数组和 `env`，保留 `ELECTRON_RUN_AS_NODE=1`。此变量只适用于启动器子进程。程序会通过标准输入和输出通信，路径含空格无需另加转义。配置不包含主机凭据。
3. 命令行可直接复制状态命令。在解压后的顶层目录，macOS 和 Linux 也能执行 `./cw status`，Windows PowerShell 使用 `.\cw.cmd status`。单独复制 macOS 应用后，启动器位于 `CogineWork Next.app/Contents/Resources/cw`。文件参数仍以调用方的当前目录为准。
4. 桌面端完全退出时，由它启动的主机也会退出。需要独立运行时，先在终端用 `./cw serve` 或 `.\cw.cmd serve` 启动主机，再打开使用同一数据目录的工作台。无需为本机集成开启远程入口。

续办时，先读回上一轮的 `outcome.remaining`、`actions` 和 `turnId`。命令行用 `cw send "继续完成未办项" --task <taskId> --continue-from <turnId> --wait`，MCP 的 `send_message` 对应 `continueFrom`。如果另一台设备已经续办，主机会拒绝过期请求。先重新读取任务，避免重复执行。普通跟进消息可以排队。

命令行 `send`、`rerun` 可加 `--review`，MCP 的 `start_task`、`send_message` 可传 `review: true`。调用方应同时检查任务状态、答复和外部动作。详见[交付状态和退出码](agent-delivery.md#给调用方的状态约定)。

下文给出使用独立 Node 24 运行时的示例。安装路径按本机实际位置替换。协议进程直接执行入口，确保标准输出只含协议消息。

## 对外 MCP

把下面的服务配置加入支持 stdio 的 MCP 客户端。给每个接入应用设置一个稳定、不同的 `--client` 名称，可用英文字母、数字、下划线和连字符。非默认数据目录需要另外提供 `--home`。

```json
{
  "mcpServers": {
    "coginework": {
      "command": "/opt/node/bin/node",
      "args": ["/opt/CogineWork-Next/dist/host/main.js", "mcp", "--client", "planner"]
    }
  }
}
```

1. `list_agents` 获取可用助手和模型。环境中没有推理服务时仍能使用内置本地工具。
2. `start_task` 提交 `{"requestId":"note-2026-01","text":"/笔记 验收清单\n检查表格公式和备注","required":"document"}`。保存返回的 `taskId` 和 `turnId`。
3. 如果响应丢失，`get_submission` 用同一 `requestId` 查询。`accepted` 代表已受理。`unknown` 时仅可用原请求号与完全一致的内容重试，原请求可能仍在路上。新工作换号。`list_tasks` 支持按 `query` 和 `offset` 找回工作。
4. `get_task` 用 `taskId` 查看轮次、提问、状态和成果版本，传回 `before` 读取更早页面。每轮的输入最多显示 6,000 字符，回答最多 16,000 字符。`read_artifact` 使用 `taskId`、`artifactId`、`version` 和可选 `offset` 读取指定版本的文字或行。原始二进制请从工作台下载。
5. `answer_question` 回答未处理的普通问题。`send_message` 追加要求，已有工作时排队。`stop_turn` 显式传入 `taskId`、`turnId` 和 `attempt`。这三种修改也都需要新的请求号。需要批准的工具仍在主机处理。

默认仅能操作同名启动器创建的任务。主人在该任务里的后续消息也会共享。未指定名称的 MCP 客户端共用 `default`。仅为可信本机集成增加 `--workspace`，允许它查询、继续和停止空间里的其他任务。该模式有独立的请求号范围。启动器名用于区分调用来源，拥有本机账户和启动命令控制权的人可以配置任意名称。这个接口不提供远程鉴权。要把外部工具接入 CogineWork，参见[扩展接入](extensions.md)。

## ACP 编辑器

把一个自定义 Agent 的可执行程序设为 Node，参数设为 `/opt/CogineWork-Next/dist/host/main.js acp --client studio`。也可加 `--agent <id>`、`--model <id>` 指定新任务初值。编辑器只接入本客户端创建的会话。服务端基于 [ACP TypeScript SDK](https://agentclientprotocol.com/libraries/typescript) 的稳定 v1 接口。

- 按 [ACP 会话协议](https://agentclientprotocol.com/protocol/v1/session-setup)，`session/new` 记录项目目录，首条消息才创建任务。`session/list` 以目录过滤、按创建顺序分页。`session/load` 校验原目录并按时间回放用户文字、改口与模型回答。工作台保留附件、过程和可编辑成果。
- 编辑器可以传入文字和内嵌文本。明确引用的当前项目文件由编辑器通过 `fs/read_text_file` 提供，支持尚未落盘的内容。消息和引用文字合计最多 64,000 字符。不会把整个目录加入工作台。图片、音频、额外目录、客户端临时 MCP 和系统提示尚未接入。
- [发送和取消](https://agentclientprotocol.com/protocol/v1/prompt-turn)共用主机执行记录。文本按变化量输出，工具有进度通知，支持表单的客户端可以回答普通问题。无需许可即可在工作台打开已有任务。需要主机批准的操作只显示待处理提示。
- 同一会话有运行时，再提交会提示忙碌。`session/cancel` 只指向该客户端正在等待的那轮。连接丢失后从列表重新加载，主机已接受的工作仍可在工作台查看。主机重启后需让编辑器重新启动 stdio 进程。
- 备份恢复会断开旧的调用方关系，任务与成果留在新工作台。先确认数据，再重新连接。

协议验收使用两个 MCP 启动器与真实 ACP SDK 子进程，覆盖丢失回执查询、错目录、抢占、表单、流式回答、网络断开和主机重启。具体编辑器的配置界面与能力声明仍需分别验收。

## 从公开事项取回原文

打开「方法 → 外部事项」或任务的「资料和成果 → 外部事项」。粘贴 GitHub Issue 或 PR 的 HTTPS 链接，核对仓库和编号，选择「加入草稿」。普通用户发出第一条带副本的消息后，主机会把该事项关联到新任务。后续可在任务内显式关联多个事项，点「重新核对」读取新版本。需要让助手参考哪个版本，就把那一版加入草稿。也可以用 `/阅读` 在本机查看摘录。

- 内置读取器只访问公开的 GitHub.com [Issue 详情](https://docs.github.com/en/rest/issues/issues#get-an-issue)及[普通讨论](https://docs.github.com/en/rest/issues/comments#list-issue-comments)，不使用 Git 凭据，不回写原站。PR 保留原类型，会标注未读取的行内评审和检查结果。讨论按[分页标记](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api)最多核对三页，每页最多 100 条，共 1.2 MB 文字。正文与讨论单独判断覆盖范围，列表为空、读取失败和部分读取有不同提示。
- 只在明确操作时请求。刷新后可比较标题、状态、正文及讨论。比较会跳过单纯的读取时间变化，超出轻量预览范围时可分别下载核对。每个任务最多 24 个事项。选择器保留最近一次和此前 12 次读取的副本，原消息仍指向各自的原件。
- 解除关联保留原始 URL 和历史副本。正在读取的旧请求不能重新建立已解除的关联。没有自动双向同步。私有平台可通过单独配置的 [MCP 连接器](extensions.md)读取，连接器的调用结果单独保存在对应轮次。
- 命令行使用 `cw sources <taskId>` 读取当前关联。`cw source <taskId> <URL>` 建立新关联，继续刷新时加 `--revision <当前编号>`。`cw trace <taskId> <turnId>` 导出该轮的执行记录。也可以在主机打开消息下方的「运行记录」。导出包括编号、时间和阶段，不含对话正文、文件路径或工具参数。

## 命令行与自动化

`cw` 代表 `node dist/host/main.js`。启动主机后另开终端，保持 `CW_HOME` 一致。查询、执行回执和诊断输出 JSON，下载成功输出本机路径。程序接入请直接执行 Node 入口。传入同一 `--request-id` 并保持正文、文件内容、选择的版本和其他参数一致，可以查回同一代主机上的原接收结果。换内容时要换编号。

```sh
node dist/host/main.js send "/表格 华东" --file examples/materials/orders.csv --require workbook --request-id demo-run-01 --wait
node dist/host/main.js tasks 华东
node dist/host/main.js usage 7
```

- 不加 `--wait` 时先返回 `taskId` 和 `turnId`。`cw wait <taskId> --turn <turnId> --timeout 60` 定位指定消息，即便它已离开最近一页。等待默认 300 秒，超时只结束本次等待。`waiting` 和暂停队列需要人处理。自动化要检查目标轮的 `status`、`verified` 和原件版本，再判断交付成功。指定交付时，`verified` 保留一份核对记录，其余在可选的 `verified.additional` 中。遍历时通过 `resourceId`、`version` 和 `hash` 关联原件，避免依赖列表顺序。工程包使用记录中的 `archive` 校验下载的文件。
- `cw revise <taskId> "仅统计已确认" --file 本月.csv --require workbook` 为当前运行补充材料并指定工作簿。省略 `--require` 保留当前交付要求，`--require none` 取消本轮的文件要求。`cw stop <taskId>` 请求停止。`cw send "下一件事" --task <taskId>` 在忙时进入独立队列。`cw answer <taskId> <questionId> "答复"` 回答提问。
- `cw show <taskId>` 获取近期消息和文件。`cw download <resourceId> <新路径>` 下载指定原件。`cw publish <taskId> <artifactId> <version> <主机目录> <文件名> --request-id <唯一编号>` 将指定版本保存到目录。`cw check-file <publicationId>` 重新核实已保存文件，外部有改动时先核对。
- `cw usage 7` 汇总最近七天已记录的模型用量。未报告的用量与费用不能推定为零。实际结算以模型服务方为准。

### 需要人工处理的工作

`cw wait` 和 `--wait` 遇到等待用户回答或确认也会返回 3，使用脚本时请处理这个分支。检查 `task.status`、`outcome.originals`、`outcome.remaining` 和 `followUps`，或用 MCP 的 `get_task` 读取任务。外部操作没有确定回执时返回 2，请查回原单，避免重复执行。详见[原件审阅](agent-delivery.md#把改稿应用到原文件)和[外部服务事件](agent-delivery.md#按服务回执和原单继续)。从主机运行 `cw skill-inspect <directory>` 可在服务启动前预览依赖。

## 飞书私聊和群聊

在一台主机运行企业自建应用的机器人。使用[飞书官方 Node SDK](https://github.com/larksuite/node-sdk/blob/main/README.md) 的长连接，主机主动连出。无需配置公网回调或先开启 Connect。登录开放平台后启用机器人，在事件订阅里选择长连接，添加[接收消息](https://open.feishu.cn/document/server-docs/im-v1/message/events/receive) `im.message.receive_v1`。按所需聊天范围开通接收、[回复](https://open.feishu.cn/document/server-docs/im-v1/message/reply)和主动发送消息所需的应用权限，完成应用发布和组织授权。使用测试应用先在私聊确认。

| 主机环境变量 | 含义 |
| --- | --- |
| `CW_FEISHU_APP_ID`、`CW_FEISHU_APP_SECRET` | 应用凭据，在启动主机的环境中提供。不要写进前端或提交到仓库 |
| `CW_FEISHU_USERS` | 必填。允许的用户在此应用下的 `open_id`，以 `ou_` 开头，逗号分隔 |
| `CW_FEISHU_AGENT` | 可选，指定新任务的助手 ID，默认 `default` |
| `CW_FEISHU_GROUPS`、`CW_FEISHU_BOT_ID` | 群聊默认关闭。填写允许的 `chat_id` 列表和机器人 `open_id` 后，只处理允许用户在指定群中明确 @ 机器人的文字。答复和可选文件会发到该群 |
| `CW_FEISHU_INPUTS=1` | 允许在私聊中引用自己发送的一份文件或图片。需要[读取指定消息](https://open.feishu.cn/document/server-docs/im-v1/message/get)和[下载消息资源](https://open.feishu.cn/api-explorer?project=im&resource=message.resource&apiName=get&version=v1)权限 |
| `CW_FEISHU_FILES=1` | 允许在文字回复后回传这一轮的成果文件。需要[上传文件](https://open.feishu.cn/document/server-docs/im-v1/file/create)权限。与读取开关相互独立 |

设置后运行 `npm start`，在工作台打开「渠道投递」，确认飞书状态是「长连接已建立」。先发一条 `/笔记 本周复盘`。同一应用、租户、会话、话题、发送人默认继续同一任务。`/new 新要求` 另开一项。助手有普通追问时直接发文字作答。工具授权需要回到工作台。

**试一次文件往返**　开启读取后，在私聊发送[样例订单](../examples/materials/orders.csv)，对该消息点「回复」并输入 `/表格 华东`。仅发送附件不会触发执行。应收到净额 2,350.00 元、软件 1,500.00 元、服务 850.00 元。开启回传后还会收到含公式的工作簿。只需识别印刷文字时，引用图片后输入 `/阅读`。主机对单个文件限制为 30 MiB，格式和模型能力仍受工作台规则约束。群聊、转发合集、语音和多文件引用暂不支持读取。普通文字回复不会带入上一条文字的附件。

收到回执表示主机已经保存工作。下载过程可在工作台停止。成功保存原件后，后续重试继续使用该原件。读不到引用资料时停止本轮，先查文件、授权和会话归属。若长时间停在重连状态，检查凭据、网络、事件订阅及应用发布状态。配置变更后重启主机。解除关联会暂停发往该会话的计划。

[飞书测试](../test/feishu.test.ts) 使用锁定版本的官方 SDK 与本地 WebSocket 和 HTTP 对端，验证握手、确认、重连、引用文件、回传、追问、重复事件和未知送达。没有连接真实组织。正式使用前还需在自己的租户验证 ID、权限和文件大小限制。

## Telegram 文字渠道

渠道使用 [Telegram Bot API](https://core.telegram.org/bots/api) 的 webhook。默认关闭。由主机运行者提供环境变量，按 [Connect 自部署](connect.md) 准备可达的 HTTPS 地址。不要把本机管理端口代理到公网。以下配置不会自动注册机器人，也不会在启动时向联系人发消息。

| 设置 | 含义 |
| --- | --- |
| `CW_TELEGRAM_TOKEN` | 机器人凭据，只在服务进程提供 |
| `CW_TELEGRAM_SECRET` | 至少 16 字符的独立 webhook 密钥，须符合 Telegram 的 `secret_token` 规则 |
| `CW_TELEGRAM_USERS` | 允许发起工作的 Telegram 发送人数字 ID，逗号分隔 |
| `CW_TELEGRAM_AGENT` | 可选，指定新任务的助手 ID，默认 `default` |
| `CW_TELEGRAM_FILES=1` | 允许向原会话发送该轮成果的固定版本，默认只回文字 |

由机器人所有者通过 [setWebhook](https://core.telegram.org/bots/api#setwebhook) 指定 `https://你的域名/api/channel/telegram` 与相同的 `secret_token`，订阅 `message`。主机检查 `X-Telegram-Bot-Api-Secret-Token`。此入口和设备配对独立。限制入口时可只向 Telegram 提供这个 POST 路径。关闭渠道请停用对应关联、移除机器人配置和已注册的 webhook。暂停配对设备的访问不等同于停用渠道。

首次收到允许的文字时创建任务，此后按机器人、聊天、话题和发送人继续。输入 `/new 新要求` 另开任务。待答问题可在原会话直接回复。工具授权请在工作台处理。群组内返回的内容可被群成员看到，建议先在个人会话测试。当前不接收 Telegram 附件和语音。

接收、工作完成和对外送达分别留记录。重复更新不再创建任务。投递中断后在主机核对送达状态，确认原会话未收到才补发，补发沿用原文和原版本。解除关联会暂停相关计划，无法撤回已发出的消息。可用 [渠道测试](../test/channel.test.ts) 和 [工作台测试](../e2e/channel.spec.ts) 在回环地址模拟服务中断与回执丢失，无需真实机器人。
