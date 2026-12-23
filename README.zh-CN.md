# ![CogineWork Next](docs/assets/coginework.svg)

<p align="center">
  简体中文　·　<a href="README.md">English</a>　·　<a href="#从源码开始">快速开始</a>　·　<a href="docs/architecture.md">架构</a>　·　<a href="CONTRIBUTING.zh-CN.md">参与开发</a>　·　<a href="LICENSE">Apache-2.0</a>
</p>

**CogineWork Next 是运行在自己电脑或服务器上的 AI 工作台。** 让助手读资料、改文件、做出能打开的成果。离开电脑后，从手机接着回答问题、核对结果。下次收到新材料，直接复用上次的做法。

![本地模型生成海边夜读会签到页，左侧是任务，中间是试用记录，右侧是能直接操作的成果](docs/assets/reading-night.png)

[复现这次夜读会](docs/demo.md) · [看配对后的手机页面](docs/assets/reading-night-mobile.png) · [不用模型，先做一份交接表](#换一份表验一次结果)

## 从源码开始

要使用双语界面，请克隆仓库并进入含 `package.json` 的目录。[v0.1.0 源码版](https://github.com/cogine-ai/coginework-next/releases/tag/v0.1.0) 仍使用原来的中文界面。推荐 [Node.js](https://nodejs.org/) **24.24.0** 和随附的 npm。首次安装需要网络，试用下面的本地示例无需模型、API 密钥或云端账号。

```sh
npm ci --ignore-scripts
npm run build
npm start
```

打开 [127.0.0.1:4747](http://127.0.0.1:4747/)。端口已占用时用 `npm start -- --port 0`，以终端输出的地址为准。按 Ctrl+C 停止。[单独试用、数据位置和常见问题](docs/start.md#第一次启动)

界面默认跟随系统或浏览器语言。中文环境显示简体中文，其他语言显示英文。在「设置 → 语言」里可以单独为这台设备选语言，手机在配对前也能选。切换语言会保留草稿和原文件。[语言和本地命令](docs/start.md#切换语言)

### 换一份表，验一次结果

1. 在「方法库 → 导入方法目录」选择整个 [examples/dispatch](examples/dispatch) 文件夹，点「加入方法库」。可选的外部查询留空。
2. 点「试用 → 先试公开样例」。打开 Excel，确认合计 **21 箱**。即使溪口的净箱数为 0，这一行也要保留。
3. 回到「方法库」，点「分拣交接」右侧的「试用」。用「选择新材料」添加 [dispatch-next.csv](examples/dispatch-next.csv)，点「在新任务中试用」。
4. 新表换了列序，槐屋 38 箱、新池 19 箱。核对合计 **57 箱**，其中「确认中」的 54 箱没有计入。上一次的工作簿仍可打开。

[查看计算规则](examples/dispatch/METHOD.md) · [桌面结果](docs/assets/dispatch.png) · [命令行复现](docs/methods.md#从命令行复现) · [窄屏查看原任务](docs/assets/dispatch-mobile.png)

## 交给 Agent 的工作

选择支持工具调用的模型。主机可发现本机 Ollama，也可在「设置」中接入兼容服务。使用外部服务时，相关输入会发给所选服务。持久化的模型凭据保存在主机数据目录的 `models.json`，不要分享这个文件。[接入模型](docs/start.md#接入模型)

> 先读这两份资料，找出需要我确认的分歧。等我答复时，先整理双方都同意的内容。确认后生成一份交接说明，保留原文件。

- **工作有来处。** 从结论回到原文和版本，逐项审阅、应用或撤回对原件的改动。[原件与复核](docs/agent-delivery.md) · [Office、PDF 与表格](docs/office.md)
- **同一件事可以换设备继续。** 浏览器、桌面和手机连接同一台主机。手机使用响应式 Web 或 PWA，主机需保持在线。[配对](docs/connect.md) · [自建转发](docs/relay.md)
- **做法可以带走。** 把说明、样例和核对条件导出成可读目录。反复纠正过的地方，可让助手用新材料试两版，再决定采用哪版。[方法与条件触发](docs/methods.md)

## 从其他入口使用

| 想做的事 | 入口 |
| --- | --- |
| 用脚本、其他 Agent 或编辑器接着工作 | [CLI](docs/integrations.md#命令行与自动化) · [MCP](docs/integrations.md#对外-mcp) · [ACP](docs/integrations.md#acp-编辑器) |
| 从聊天软件发起任务或收取结果 | [飞书](docs/integrations.md#飞书私聊和群聊) · [Telegram](docs/integrations.md#telegram-文字渠道) |
| 给助手增加工具、技能或浏览器能力 | [扩展指南](docs/extensions.md) · [示例](examples/) |
| 自己托管、备份或从旧版迁移 | [部署](docs/connect.md#在自有服务器部署) · [迁移与恢复](docs/migration.md) |

## 桌面与开发

工作台基于 TypeScript、React、Node.js、SQLite 和 Pi Durable / pi-ai。桌面壳使用 Electron。每个工作空间由一台主机写入。首版面向个人使用，提供源码，不附带签名安装包或原生手机 App。

构建后运行 `npm run test:source`，可在临时目录复验首次使用和重启。开始改代码前请读[贡献指南](CONTRIBUTING.zh-CN.md)。[更新记录](CHANGELOG.md) · [桌面开发](docs/start.md#桌面与开发) · [架构与路线](docs/architecture.md) · [验收步骤](.agents/skills/verify-coginework/SKILL.md) · [私下报告问题](SECURITY.md)

## 许可

项目自有代码按 [Apache License 2.0](LICENSE) 授权。第三方组件保留各自的许可。[项目声明](NOTICE) · [组件来源与归属](docs/sources.md)
